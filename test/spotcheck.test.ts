// M3: history spot checks (PLAN §6.4), with made-up history pages.

import { describe, expect, it } from 'vitest';
import type { HistoryPage } from '../src/browser/page.js';
import type { HandlerResult } from '../src/engine/handlers/types.js';
import { runJob, type ReplayTarget } from '../src/engine/runner.js';
import { applySpotCheck } from '../src/engine/spotcheck.js';
import { applyPlan } from '../src/planner/plan.js';
import { defaultSettings, Settings } from '../src/settings.js';
import { createJob, importItems, jobStats, mustGetJob, openDb, updateJob, type Db, type Entry } from '../src/store/db.js';
import { parseTakeout } from '../src/takeout/parse.js';
import { VID, watch } from './fixtures/takeout.js';

/** A job with `n` videos, one minute apart, oldest first. */
function setup(n: number, settings: Partial<Settings> = {}) {
  const db = openDb(':memory:');
  const job = createJob(db, 'spot', 'test');
  const s = Settings.parse({ ...defaultSettings(), ...settings });
  updateJob(db, job.id, { settings: s });
  const file = Array.from({ length: n }, (_, i) => watch(i + 1, new Date(Date.UTC(2024, 0, 1, 0, n - i)).toISOString()));
  const p = parseTakeout(file);
  importItems(db, job.id, { filename: 'w.json', sha256: 'w', kind: p.fileKind }, p.items, {});
  applyPlan(db, job.id, s);
  return { db, jobId: job.id, s };
}

/** Marks the first `n` videos (in replay order) done, one second apart, with `attempts`. */
function finish(db: Db, jobId: number, n: number, attempts = 1, start = Date.UTC(2026, 0, 1)) {
  const rows = db.prepare("SELECT id FROM entries WHERE job_id = ? AND status = 'pending' ORDER BY seq LIMIT ?").all(jobId, n) as { id: number }[];
  rows.forEach((r, i) =>
    db.prepare("UPDATE entries SET status = 'done', attempts = ?, finished_at = ? WHERE id = ?").run(attempts, new Date(start + i * 1000).toISOString(), r.id),
  );
}

const videoIds = (db: Db, jobId: number, status: string) =>
  (db.prepare('SELECT video_id FROM entries WHERE job_id = ? AND status = ? ORDER BY seq').all(jobId, status) as { video_id: string }[]).map(
    (r) => r.video_id,
  );

/** History page as YouTube would show it: newest first, full bars unless overridden. */
const page = (ids: string[], pct: Record<string, number> = {}, state: HistoryPage['state'] = 'on'): HistoryPage => ({
  state,
  items: [...ids].reverse().map((videoId) => ({ videoId, pct: pct[videoId] ?? 100 })),
});

const NOW = '2026-01-02T00:00:00.000Z';
const MINUTE_BEFORE_NOW = '2026-01-01T23:59:00.000Z';

describe('spot check', () => {
  it('passes when the recent videos are there with full bars, and remembers the time', () => {
    const { db, jobId, s } = setup(12);
    finish(db, jobId, 12);
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(videoIds(db, jobId, 'done')), s, NOW);
    expect(r).toMatchObject({ pause: null, checked: 10, requeued: 0, failed: 0, level: 'info' });
    expect(r.summary).toMatch(/10\/10 in history with a full bar/);
    expect(mustGetJob(db, jobId).history_checked_at).toBe(MINUTE_BEFORE_NOW);
    // Nothing new since: the next check has nothing to look for.
    expect(applySpotCheck(db, mustGetJob(db, jobId), page([]), s, NOW).checked).toBe(0);
  });

  it('a missing video or a short bar goes back in the queue once', () => {
    const { db, jobId, s } = setup(10);
    finish(db, jobId, 10);
    const done = videoIds(db, jobId, 'done');
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(done.filter((v) => v !== VID(3)), { [VID(5)]: 12 }), s, NOW);
    expect(r).toMatchObject({ pause: null, requeued: 2, failed: 0, level: 'warn' });
    expect(videoIds(db, jobId, 'pending').sort()).toEqual([VID(3), VID(5)].sort());
  });

  it('a video still missing after its retry fails; a second short bar only warns', () => {
    const { db, jobId, s } = setup(10);
    finish(db, jobId, 10, 2);
    const done = videoIds(db, jobId, 'done');
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(done.filter((v) => v !== VID(3)), { [VID(5)]: 12 }), s, NOW);
    expect(r).toMatchObject({ pause: null, requeued: 0, failed: 1 });
    expect(videoIds(db, jobId, 'failed')).toEqual([VID(3)]);
    expect(videoIds(db, jobId, 'done')).toContain(VID(5));
  });

  it('most of the sample missing pauses and re-queues everything since the last good check', () => {
    const { db, jobId, s } = setup(30);
    finish(db, jobId, 10);
    applySpotCheck(db, mustGetJob(db, jobId), page(videoIds(db, jobId, 'done')), s, NOW); // passes
    finish(db, jobId, 20, 1, Date.parse(NOW) + 1000); // 20 more, after the good check
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(videoIds(db, jobId, 'done').slice(0, 10)), s, '2026-01-03T00:00:00.000Z');
    expect(r.pause).toMatch(/10 of 10 recent videos aren’t in YouTube history/);
    expect(r.requeued).toBe(20); // all 20 since the good check, not just the sample
    expect(jobStats(db, jobId).byStatus).toMatchObject({ done: 10, pending: 20 });
    expect(mustGetJob(db, jobId).history_checked_at).toBe(MINUTE_BEFORE_NOW); // unchanged
  });

  it('paused history pauses and re-queues everything since the last good check', () => {
    const { db, jobId, s } = setup(5);
    finish(db, jobId, 5);
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(videoIds(db, jobId, 'done'), {}, 'off'), s, NOW);
    expect(r.pause).toBe('Watch history is paused on this account');
    expect(r.requeued).toBe(5);
  });

  it('music videos: a short bar is expected in quick mode, retried in play-in-full mode', () => {
    for (const mode of ['quick', 'full'] as const) {
      const { db, jobId, s } = setup(10, { musicVideos: mode });
      finish(db, jobId, 10);
      db.prepare(`UPDATE entries SET evidence_json = '{"category":"Music"}' WHERE job_id = ? AND video_id = ?`).run(jobId, VID(4));
      const done = videoIds(db, jobId, 'done');
      const r = applySpotCheck(db, mustGetJob(db, jobId), page(done, { [VID(4)]: 10 }), s, NOW);
      if (mode === 'quick') {
        expect(r).toMatchObject({ requeued: 0, level: 'info' });
        expect(r.summary).toMatch(/1 music video\(s\) with the expected short bar/);
      } else expect(r).toMatchObject({ requeued: 1, level: 'warn' });
    }
  });

  it('videos finished in the last minute wait for the next check (YouTube updates bars late)', () => {
    const { db, jobId, s } = setup(10);
    finish(db, jobId, 10, 1, Date.parse(NOW) - 30_000); // all within the last minute
    const r = applySpotCheck(db, mustGetJob(db, jobId), page([]), s, NOW);
    expect(r).toMatchObject({ checked: 0, requeued: 0, pause: null });
  });

  it('a short bar is re-queued with a marker, so the retry can play it in full', () => {
    const { db, jobId, s } = setup(10, { musicVideos: 'full' });
    finish(db, jobId, 10);
    const done = videoIds(db, jobId, 'done');
    applySpotCheck(db, mustGetJob(db, jobId), page(done, { [VID(2)]: 10 }), s, NOW);
    expect(db.prepare('SELECT status, last_error FROM entries WHERE job_id = ? AND video_id = ?').get(jobId, VID(2))).toEqual({
      status: 'pending',
      last_error: 'history bar not full',
    });
  });

  it('leaves out videos replayed on YouTube Music (they are not on /feed/history)', () => {
    const { db, jobId, s } = setup(10);
    finish(db, jobId, 10);
    db.prepare(`UPDATE entries SET evidence_json = '{"site":"music"}' WHERE job_id = ? AND video_id IN (?, ?, ?)`).run(jobId, VID(1), VID(2), VID(3));
    const done = videoIds(db, jobId, 'done').filter((v) => ![VID(1), VID(2), VID(3)].includes(v));
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(done), s, NOW);
    expect(r).toMatchObject({ checked: 7, requeued: 0, pause: null, level: 'info' });
  });

  it('leaves out Shorts (/feed/history lists only a few of them)', () => {
    const { db, jobId, s } = setup(10);
    finish(db, jobId, 10);
    db.prepare(`UPDATE entries SET evidence_json = '{"site":"www","short":true}' WHERE job_id = ? AND video_id IN (?, ?, ?, ?, ?, ?)`).run(jobId, VID(1), VID(2), VID(3), VID(4), VID(5), VID(6));
    const done = videoIds(db, jobId, 'done').filter((v) => ![VID(1), VID(2), VID(3), VID(4), VID(5), VID(6)].includes(v));
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(done), s, NOW);
    expect(r).toMatchObject({ checked: 4, requeued: 0, pause: null, level: 'info' });
  });

  it('respects the sample size and full-bar settings', () => {
    const { db, jobId, s } = setup(10, { spotCheckSize: 3, fullBarPct: 50 });
    finish(db, jobId, 10);
    const done = videoIds(db, jobId, 'done');
    const r = applySpotCheck(db, mustGetJob(db, jobId), page(done, { [done.at(-1)!]: 60 }), s, NOW);
    expect(r).toMatchObject({ checked: 3, requeued: 0, level: 'info' });
  });
});

// ---- in the runner ---------------------------------------------------------------------

const ME = { loggedIn: true, datasyncId: 'acct-1||', delegatedSessionId: null, sessionIndex: 0, avatarAlt: null };

function target(historyFor: (replayed: string[]) => HistoryPage) {
  const replayed: string[] = [];
  const t: ReplayTarget & { replayed: string[]; checks: number } = {
    replayed,
    checks: 0,
    identity: async () => ME,
    replay: async (e: Entry): Promise<HandlerResult> => {
      replayed.push(e.video_id!);
      return { status: 'done', ms: 1 };
    },
    history: async () => {
      t.checks++;
      return historyFor(replayed);
    },
    close: async () => {},
  };
  return t;
}
const noWait = async () => {};

describe('runner spot checks', () => {
  it('checks at the start, every N items and once before completing; a healthy run completes', async () => {
    const { db, jobId } = setup(12, { spotCheckEvery: 5 });
    const t = target((r) => page(r));
    const res = await runJob(db, jobId, t, { sleep: noWait, historySettleMs: 0 });
    expect(res.stop).toBe('completed');
    expect(t.checks).toBe(4); // start, after 5, after 10, and a last one before completing (11–12)
    expect(mustGetJob(db, jobId).history_checked_at).not.toBeNull();
  });

  it('pauses when history gets paused mid-run, and the lost videos replay again on resume', async () => {
    const { db, jobId } = setup(12, { spotCheckEvery: 5 });
    let paused = false;
    const t = target((r) => (paused ? page(r.slice(0, 5), {}, 'off') : page(r)));
    const run1 = runJob(db, jobId, t, {
      historySettleMs: 0,
      sleep: async () => {
        if (t.replayed.length === 7) paused = true; // history switched off after item 7
      },
    });
    const res = await run1;
    expect(res.stop).toBe('paused');
    expect(mustGetJob(db, jobId).pause_reason).toBe('Watch history is paused on this account');
    // Videos 6–10 (after the last good check) are back in the queue. Ones finished in the same
    // millisecond as that check may be re-checked too, which is harmless.
    const done = jobStats(db, jobId).byStatus.done ?? 0;
    expect(done).toBeLessThanOrEqual(5);
    expect(done).toBeGreaterThan(0);
    const queued = videoIds(db, jobId, 'pending');
    expect(queued.slice(-7)).toEqual([VID(7), VID(6), VID(5), VID(4), VID(3), VID(2), VID(1)]);

    // History back on: resume replays the lost ones again, in their original order, then the rest.
    paused = false;
    const before = t.replayed.length;
    const res2 = await runJob(db, jobId, t, { sleep: noWait, historySettleMs: 0 });
    expect(res2.stop).toBe('completed');
    expect(t.replayed.slice(before)).toEqual(queued);
  });

  it('pauses at the start if watch history is off', async () => {
    const { db, jobId } = setup(3);
    const t = target(() => page([], {}, 'off'));
    const res = await runJob(db, jobId, t, { sleep: noWait, historySettleMs: 0 });
    expect(res.stop).toBe('paused');
    expect(t.replayed).toEqual([]);
  });

  it('a history page that fails to load is skipped with a warning, not a pause', async () => {
    const { db, jobId } = setup(3, { spotCheckEvery: 1 });
    const t = target(() => {
      throw new Error('net::ERR_TIMED_OUT');
    });
    const res = await runJob(db, jobId, t, { sleep: noWait, historySettleMs: 0 });
    expect(res.stop).toBe('completed');
  });
});
