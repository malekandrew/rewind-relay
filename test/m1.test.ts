import { describe, expect, it } from 'vitest';
import { runJob, type ReplayTarget } from '../src/engine/runner.js';
import { capWaitMs, inQuietHours, msUntilQuietEnds } from '../src/engine/pacing.js';
import type { HandlerResult } from '../src/engine/handlers/types.js';
import { applyPlan } from '../src/planner/plan.js';
import { estimateSeconds } from '../src/planner/estimate.js';
import { defaultSettings, parseSettingArgs, Settings } from '../src/settings.js';
import {
  createJob,
  importItems,
  jobStats,
  markInProgress,
  mustGetJob,
  nextPending,
  openDb,
  retryEntries,
  setUserSkip,
  updateJob,
  type Db,
  type Entry,
} from '../src/store/db.js';
import { parseTakeout } from '../src/takeout/parse.js';
import { SEARCH_FILE, VID, WATCH_FILE } from './fixtures/takeout.js';

function setup(settings: Partial<Settings> = {}) {
  const db = openDb(':memory:');
  const job = createJob(db, 'test', 'test');
  const s = Settings.parse({ ...defaultSettings(), ...settings });
  updateJob(db, job.id, { settings: s });
  for (const [name, file] of [
    ['watch-history.json', WATCH_FILE],
    ['search-history.json', SEARCH_FILE],
  ] as const) {
    const p = parseTakeout(file);
    importItems(db, job.id, { filename: name, sha256: name, kind: p.fileKind }, p.items, {});
  }
  applyPlan(db, job.id, s);
  return { db, jobId: job.id };
}

const pendingInOrder = (db: Db, jobId: number) =>
  (
    db.prepare("SELECT * FROM entries WHERE job_id = ? AND status = 'pending' ORDER BY seq").all(jobId) as Entry[]
  ).map((e) => (e.kind === 'search' ? `s:${e.query}` : `${e.kind[0]}:${e.video_id ?? e.post_id}`));

const status = (db: Db, jobId: number, where: string) =>
  db.prepare(`SELECT status, skip_reason FROM entries WHERE job_id = ? AND ${where}`).all(jobId) as {
    status: string;
    skip_reason: string | null;
  }[];

describe('takeout parser', () => {
  it('classifies every edge case from the README', () => {
    const w = parseTakeout(WATCH_FILE);
    expect(w.fileKind).toBe('watch');
    expect(w.items.map((i) => [i.kind, i.source, i.importSkip])).toEqual([
      ['watch', 'youtube', null],
      ['watch', 'youtube', null],
      ['watch', 'music', null],
      ['watch', 'youtube', 'auto:ad'],
      ['watch', 'youtube', 'auto:removed'],
      ['post', 'youtube', null],
      ['other', 'youtube', 'auto:other'],
      ['watch', 'youtube', null],
      ['watch', 'youtube', null],
    ]);
    expect(w.items[0]).toMatchObject({ videoId: VID(1), title: 'Test video 1', channel: 'Channel 1' });
    const s = parseTakeout(SEARCH_FILE);
    expect(s.fileKind).toBe('search');
    expect(s.items[0]).toMatchObject({ kind: 'search', query: 'Cats  Playing', dedupeKey: 'cats playing' });
    expect(s.items[2]).toMatchObject({ kind: 'other', importSkip: 'auto:ask_youtube' });
  });

  it('counts entries that are not Takeout-shaped as invalid', () => {
    expect(parseTakeout([{ nope: 1 }, { title: 'x', time: 'not a date' }]).invalid).toBe(2);
    expect(() => parseTakeout({})).toThrow(/JSON array/);
  });
});

describe('store: import', () => {
  it('ignores a re-imported file and items already present from an overlapping export', () => {
    const { db, jobId } = setup();
    const p = parseTakeout(WATCH_FILE);
    expect(importItems(db, jobId, { filename: 'w', sha256: 'watch-history.json', kind: 'watch' }, p.items, {}).duplicateFile).toBe(true);
    const r = importItems(db, jobId, { filename: 'w2', sha256: 'other-hash', kind: 'watch' }, p.items, {});
    expect(r).toMatchObject({ added: 0, alreadyPresent: p.items.length });
  });
});

describe('planner', () => {
  it('unique + merged: newest of each key, one oldest-first timeline', () => {
    const { db, jobId } = setup();
    expect(pendingInOrder(db, jobId)).toEqual([
      `w:${VID(6)}`, // 02-28
      's:piano cover', // 02-29 (music search)
      `w:${VID(2)}`, // 03-04 09:00
      's:lofi beats', // 03-04 11:00
      `w:${VID(3)}`, // 03-04 12:00 (music)
      's:Cats  Playing', // 03-05 09:00, newest "cats playing"
      `w:${VID(1)}`, // 03-05 10:00, newest watch of video 1
    ]);
    expect(status(db, jobId, "query = 'cats playing'")).toEqual([{ status: 'skipped', skip_reason: 'auto:duplicate' }]);
    expect(status(db, jobId, "kind = 'post'")).toEqual([{ status: 'skipped', skip_reason: 'auto:toggle_posts' }]);
  });

  it('separate order: watches, then posts, then searches', () => {
    const { db, jobId } = setup({ order: 'separate', includePosts: true });
    expect(pendingInOrder(db, jobId)).toEqual([
      `w:${VID(6)}`,
      `w:${VID(2)}`,
      `w:${VID(3)}`,
      `w:${VID(1)}`,
      'p:UgkxTestPost1',
      's:piano cover',
      's:lofi beats',
      's:Cats  Playing',
    ]);
  });

  it('a chosen period leaves out dated items outside it, and widening it brings them back', () => {
    const { db, jobId } = setup();
    const s = mustGetJob(db, jobId).settings;
    applyPlan(db, jobId, { ...s, rangeFrom: '2024-03-04', rangeUntil: '2024-03-05' });
    expect(pendingInOrder(db, jobId)).toEqual([`w:${VID(2)}`, 's:lofi beats', `w:${VID(3)}`]);
    expect(status(db, jobId, `video_id = '${VID(6)}'`)).toEqual([{ status: 'skipped', skip_reason: 'auto:out_of_range' }]);
    applyPlan(db, jobId, { ...s, rangeFrom: null, rangeUntil: null });
    expect(pendingInOrder(db, jobId)).toHaveLength(7);
    expect(Settings.safeParse({ rangeFrom: 'last year' }).success).toBe(false);
  });

  it('toggles re-plan only items not yet done; user skips are sticky', () => {
    const { db, jobId } = setup();
    const id = (where: string) => (db.prepare(`SELECT id FROM entries WHERE job_id = ? AND ${where}`).get(jobId) as { id: number }).id;
    // Video 6 is done, video 2 skipped by the user.
    db.prepare("UPDATE entries SET status = 'done' WHERE id = ?").run(id(`video_id = '${VID(6)}'`));
    setUserSkip(db, jobId, [id(`video_id = '${VID(2)}'`)], true);

    const s = { ...mustGetJob(db, jobId).settings, includeMusic: false, videos: 'all' as const };
    applyPlan(db, jobId, s);
    expect(status(db, jobId, `video_id = '${VID(6)}'`)).toEqual([{ status: 'done', skip_reason: null }]);
    expect(status(db, jobId, `video_id = '${VID(2)}'`)).toEqual([{ status: 'skipped', skip_reason: 'user' }]);
    expect(status(db, jobId, `video_id = '${VID(3)}'`)).toEqual([{ status: 'skipped', skip_reason: 'auto:toggle_music' }]);
    // Music searches have their own switch: still on here.
    expect(status(db, jobId, "query = 'piano cover'")).toEqual([{ status: 'pending', skip_reason: null }]);
    applyPlan(db, jobId, { ...s, includeMusicSearches: false, includeSearches: false });
    expect(status(db, jobId, "query = 'piano cover'")).toEqual([{ status: 'skipped', skip_reason: 'auto:toggle_music_searches' }]);
    expect(
      (db.prepare("SELECT DISTINCT skip_reason r FROM entries WHERE job_id = ? AND kind = 'search' AND source = 'youtube'").all(jobId) as { r: string }[]).map((x) => x.r),
    ).toEqual(['auto:toggle_searches']);
    applyPlan(db, jobId, s);
    // "all": both watches of video 1 now replay
    expect(status(db, jobId, `video_id = '${VID(1)}'`).map((r) => r.status)).toEqual(['pending', 'pending']);
    // Import skips never change
    expect(status(db, jobId, `video_id = '${VID(4)}'`)).toEqual([{ status: 'skipped', skip_reason: 'auto:ad' }]);

    setUserSkip(db, jobId, [id(`video_id = '${VID(2)}'`)], false);
    applyPlan(db, jobId, s);
    expect(status(db, jobId, `video_id = '${VID(2)}'`)).toEqual([{ status: 'pending', skip_reason: null }]);
  });
});

// ---- runner -------------------------------------------------------------------

const ME = { loggedIn: true, datasyncId: 'acct1||', delegatedSessionId: null, sessionIndex: '0', avatarAlt: null };

function fakeTarget(script: (e: Entry, n: number) => HandlerResult | Promise<HandlerResult> = () => ({ status: 'done', ms: 1 })) {
  const replayed: string[] = [];
  let identity = ME;
  const t: ReplayTarget & { replayed: string[]; setIdentity(i: typeof ME): void } = {
    replayed,
    setIdentity: (i) => (identity = i),
    identity: async () => identity,
    replay: async (e) => {
      replayed.push(e.kind === 'search' ? `s:${e.query}` : `${e.kind[0]}:${e.video_id}`);
      return script(e, replayed.length);
    },
    close: async () => {},
  };
  return t;
}
const noWait = async () => {};

describe('runner', () => {
  it('replays everything oldest first, captures the identity, completes the job', async () => {
    const { db, jobId } = setup();
    const expected = pendingInOrder(db, jobId);
    const t = fakeTarget();
    const r = await runJob(db, jobId, t, { sleep: noWait });
    expect(r).toMatchObject({ stop: 'completed', done: 7, processed: 7 });
    expect(t.replayed).toEqual(expected);
    const job = mustGetJob(db, jobId);
    expect(job.status).toBe('completed');
    expect(job.expected_identity).toBe('acct1|||'); // datasyncId | delegatedSessionId
  });

  it('resumes after a crash: the interrupted item is replayed, nothing is lost or repeated', async () => {
    const { db, jobId } = setup();
    const expected = pendingInOrder(db, jobId);
    // First run: 3 items, then "the container is killed" while the 4th is in progress.
    const t1 = fakeTarget();
    await runJob(db, jobId, t1, { sleep: noWait, limit: 3 });
    markInProgress(db, nextPending(db, jobId)!.id);

    const t2 = fakeTarget();
    const r = await runJob(db, jobId, t2, { sleep: noWait });
    expect(r.requeuedOnStart).toBe(1);
    expect([...t1.replayed, ...t2.replayed]).toEqual(expected);
    expect(jobStats(db, jobId).byStatus).toMatchObject({ done: 7 });
  });

  it('stops cleanly on a signal, leaving the job paused and resumable', async () => {
    const { db, jobId } = setup();
    const ac = new AbortController();
    const t = fakeTarget((_e, n) => {
      if (n === 2) ac.abort();
      return { status: 'done', ms: 1 };
    });
    const r = await runJob(db, jobId, t, { sleep: noWait, signal: ac.signal });
    expect(r).toMatchObject({ stop: 'stopped', processed: 2 });
    expect(mustGetJob(db, jobId)).toMatchObject({ status: 'paused', pause_reason: 'Stopped by user' });
  });

  it('pauses on a bot check and re-queues that item', async () => {
    const { db, jobId } = setup();
    const t = fakeTarget((_e, n) => (n === 2 ? { status: 'failed', reason: 'blocked: captcha', ms: 1 } : { status: 'done', ms: 1 }));
    const r = await runJob(db, jobId, t, { sleep: noWait });
    expect(r.stop).toBe('paused');
    expect(mustGetJob(db, jobId).pause_reason).toMatch(/Bot check/);
    expect(jobStats(db, jobId).byStatus).toMatchObject({ done: 1, pending: 6 });
  });

  it('circuit breaker: pauses after N failures in a row; retry re-queues them', async () => {
    const { db, jobId } = setup({ maxConsecutiveFailures: 3 });
    const t = fakeTarget(() => ({ status: 'failed', reason: 'timed out', ms: 1 }));
    const r = await runJob(db, jobId, t, { sleep: noWait });
    expect(r).toMatchObject({ stop: 'paused', failed: 3 });
    expect(mustGetJob(db, jobId).pause_reason).toMatch(/3 failures in a row/);
    expect(retryEntries(db, jobId, 'failed')).toBe(3);
  });

  it('pauses if the signed-in account changes', async () => {
    const { db, jobId } = setup({ guardEvery: 2 });
    const t = fakeTarget((_e, n) => {
      if (n === 2) t.setIdentity({ ...ME, datasyncId: 'someone-else||' });
      return { status: 'done', ms: 1 };
    });
    const r = await runJob(db, jobId, t, { sleep: noWait });
    expect(r).toMatchObject({ stop: 'paused', processed: 2 });
    expect(mustGetJob(db, jobId).pause_reason).toMatch(/Wrong account/);
  });

  it('a Chrome disconnect re-queues the item instead of failing it', async () => {
    const { db, jobId } = setup();
    let thrown = false;
    const t = fakeTarget(() => {
      if (!thrown) {
        thrown = true;
        throw new Error('Chrome connection lost (socket closed)');
      }
      return { status: 'done', ms: 1 };
    });
    const r = await runJob(db, jobId, t, { sleep: noWait });
    expect(r).toMatchObject({ stop: 'completed', done: 7, failed: 0 });
  });
});

describe('pacing', () => {
  const s = (q: [number, number] | null) => Settings.parse({ quietHours: q });
  it('quiet hours, including ones that wrap midnight', () => {
    const at = (h: number) => new Date(2024, 0, 1, h, 30);
    expect(inQuietHours(s([1, 7]), at(3))).toBe(true);
    expect(inQuietHours(s([1, 7]), at(7))).toBe(false);
    expect(inQuietHours(s([23, 6]), at(0))).toBe(true);
    expect(inQuietHours(s([23, 6]), at(12))).toBe(false);
    expect(msUntilQuietEnds(s([23, 6]), at(5))).toBe(30 * 60_000);
  });
  it('rolling caps wait until the oldest item leaves the window', () => {
    const now = new Date('2024-01-01T12:00:00Z');
    expect(capWaitMs(199, 200, '2024-01-01T11:30:00Z', 3_600_000, now)).toBe(0);
    expect(capWaitMs(200, 200, '2024-01-01T11:30:00Z', 3_600_000, now)).toBe(30 * 60_000);
  });
  it('estimate respects the daily cap', () => {
    const st = Settings.parse({ dailyCap: 2500 });
    expect(estimateSeconds({ watch: 5000 }, st)).toBeGreaterThanOrEqual(2 * 86_400);
    expect(estimateSeconds({ watch: 5000 }, Settings.parse({ dailyCap: 0, hourlyCap: 0 }))).toBeLessThan(86_400);
  });
});

describe('settings args', () => {
  it('parses key=value pairs', () => {
    expect(parseSettingArgs(['videos=all', 'includeMusic=false', 'delayMinSec=1.5', 'quietHours=1-7', 'quietHours=null'])).toEqual({
      videos: 'all',
      includeMusic: false,
      delayMinSec: 1.5,
      quietHours: null,
    });
    expect(() => parseSettingArgs(['nope=1'])).toThrow(/unknown setting/);
  });
  it('presets set every pacing value, and single values can follow', () => {
    expect(parseSettingArgs(['preset=unlimited', 'delayMaxSec=2'])).toMatchObject({ hourlyCap: 0, dailyCap: 0, breakEvery: 0, delayMaxSec: 2 });
    expect(() => parseSettingArgs(['preset=warp'])).toThrow(/unknown preset/);
  });
  it('a cap of 0 means no limit', () => {
    expect(capWaitMs(10_000, 0, '2024-01-01T11:30:00Z', 3_600_000, new Date('2024-01-01T12:00:00Z'))).toBe(0);
  });
});

describe('settings upgrade', () => {
  it('older jobs: Music searches follow the old Music switch', () => {
    const db = openDb(':memory:');
    const j = createJob(db, 'old', 'p');
    db.prepare('UPDATE jobs SET settings_json = ? WHERE id = ?').run(JSON.stringify({ includeMusic: false }), j.id);
    expect(mustGetJob(db, j.id).settings).toMatchObject({ includeMusic: false, includeMusicSearches: false, includeVideos: true });
    db.prepare('UPDATE jobs SET settings_json = ? WHERE id = ?').run(JSON.stringify({ includeMusic: false, includeMusicSearches: true }), j.id);
    expect(mustGetJob(db, j.id).settings.includeMusicSearches).toBe(true);
  });
});
