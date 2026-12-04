// M5: subscriptions and YouTube Music library on the history timeline (PLAN §12).
// SYNTHETIC data only.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HandlerResult } from '../src/engine/handlers/types.js';
import { runJob, type ReplayTarget } from '../src/engine/runner.js';
import { estimateSeconds } from '../src/planner/estimate.js';
import { applyPlan } from '../src/planner/plan.js';
import { availableData } from '../src/server/app.js';
import { defaultSettings, Settings, unavailableRules } from '../src/settings.js';
import { createJob, mustGetJob, openDb, updateJob, type Db, type Entry } from '../src/store/db.js';
import { parseCsv, parseTakeoutCsv } from '../src/takeout/csv.js';
import { importTakeoutFile } from '../src/takeout/import.js';
import { VID } from './fixtures/takeout.js';

const ch = (n: number) => `UC${String(n).padStart(22, '0')}`;
const watchOf = (n: number, channel: number, time: string, header = 'YouTube') => ({
  header,
  title: `Watched Video ${n}`,
  titleUrl: `https://${header === 'YouTube Music' ? 'music' : 'www'}.youtube.com/watch?v=${VID(n)}`,
  subtitles: [{ name: `Channel ${channel}`, url: `https://www.youtube.com/channel/${ch(channel)}` }],
  time,
});

const SUBS_CSV = [
  'Channel Id,Channel Url,Channel Title',
  `${ch(1)},http://www.youtube.com/channel/${ch(1)},Channel 1`,
  `${ch(2)},http://www.youtube.com/channel/${ch(2)},"Channel 2, with a comma"`,
  `${ch(9)},http://www.youtube.com/channel/${ch(9)},Never Watched`,
  'not-an-id,x,y',
  '',
].join('\n');

const LIB_CSV = [
  'Video ID,Song Title,Album Title,Artist Name 1,Artist Name 2,Artist Name 3',
  `${VID(3)},Song 3,Album,Artist A,Artist B,`,
  ` ${VID(4)},Song 4,Album,Artist A,,`, // stray leading space, as in real exports
  `${VID(8)},Never Played,Album,Artist C,,`,
].join('\r\n');

// Oldest first in time: v1 (ch1) 01-01, v2 (ch1) 01-02, v3 music 01-03, v5 (ch2) 01-04, v4 www 01-05.
const HISTORY = [
  watchOf(4, 2, '2024-01-05T00:00:00.000Z'),
  watchOf(5, 2, '2024-01-04T00:00:00.000Z'),
  watchOf(3, 5, '2024-01-03T00:00:00.000Z', 'YouTube Music'),
  watchOf(2, 1, '2024-01-02T00:00:00.000Z'),
  watchOf(1, 1, '2024-01-01T00:00:00.000Z'),
];

function setup(settings: Partial<Settings> = {}, files: ('history' | 'subs' | 'lib')[] = ['history', 'subs', 'lib']) {
  const db = openDb(join(mkdtempSync(join(tmpdir(), 'rr-m5-')), 'rr.sqlite'));
  const job = createJob(db, 'm5', 'test');
  const s = Settings.parse({ ...defaultSettings(), spotCheckEvery: 0, ...settings });
  updateJob(db, job.id, { settings: s, expected_identity: 'acct-1|||', status: 'ready' });
  if (files.includes('history')) importTakeoutFile(db, job.id, Buffer.from(JSON.stringify(HISTORY)), 'watch-history.json');
  if (files.includes('subs')) importTakeoutFile(db, job.id, Buffer.from(SUBS_CSV), 'subscriptions.csv');
  if (files.includes('lib')) importTakeoutFile(db, job.id, Buffer.from('﻿' + LIB_CSV), 'music library songs.csv');
  return { db, job: mustGetJob(db, job.id) };
}

const order = (db: Db, jobId: number) =>
  (db.prepare("SELECT * FROM entries WHERE job_id = ? AND status = 'pending' ORDER BY seq").all(jobId) as Entry[]).map((e) =>
    e.kind === 'watch' ? `w${Number(e.video_id!.slice(3))}` : e.kind === 'subscribe' ? `sub${Number(e.channel_id!.slice(2))}` : `lib${Number(e.video_id!.slice(3))}`,
  );

describe('Takeout CSVs', () => {
  it('parses quoted fields, CRLF and a BOM', () => {
    expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3\n')).toEqual([
      ['a', 'b, c', 'd "e"'],
      ['1', '2', '3'],
    ]);
  });

  it('recognises subscriptions and the music library by their header, not the file name', () => {
    const subs = parseTakeoutCsv(SUBS_CSV)!;
    expect(subs.kind).toBe('subscriptions');
    expect(subs.items.map((i) => i.channelId)).toEqual([ch(1), ch(2), ch(9)]);
    expect(subs.items[1]!.title).toBe('Channel 2, with a comma');
    expect(subs.invalid).toBe(1);
    const lib = parseTakeoutCsv(LIB_CSV)!;
    expect(lib.kind).toBe('music_library');
    expect(lib.items.map((i) => i.videoId)).toEqual([VID(3), VID(4), VID(8)]);
    expect(lib.items[0]!.channel).toBe('Artist A, Artist B');
    expect(parseTakeoutCsv('Foo,Bar\n1,2')).toBeNull();
    // The old account's own channel file looks similar but isn't a subscription list.
    expect(parseTakeoutCsv(`Channel ID,Channel Title (Original),Channel Visibility\n${ch(5)},Me,Public\n`)).toBeNull();
  });

  it('imports by content, stores the history channel IDs, and skips actions already imported', () => {
    const { db, job } = setup();
    const w = db.prepare("SELECT channel_id FROM entries WHERE kind = 'watch' AND video_id = ?").get(VID(1)) as { channel_id: string };
    expect(w.channel_id).toBe(ch(1));
    // A later export with the same channels (different bytes) adds nothing new.
    const r = importTakeoutFile(db, job.id, Buffer.from(SUBS_CSV + `${ch(1)},x,Channel 1 renamed\n`), 'subs2.csv');
    expect(r.duplicateFile).toBe(false);
    expect(r.added).toBe(0);
    expect(() => importTakeoutFile(db, job.id, Buffer.from('Foo,Bar\n1,2'), 'x.csv')).toThrow(/not a file Rewind Relay knows/);
  });
});

describe('placement on the timeline (PLAN §12.3)', () => {
  it('subscribes after the first watch of the channel, saves after the song, unknowns at the start', () => {
    const { db, job } = setup();
    expect(order(db, job.id)).toEqual(['sub9', 'lib8', 'w1', 'sub1', 'w2', 'w3', 'lib3', 'w5', 'sub2', 'w4', 'lib4']);
    const rows = db.prepare("SELECT * FROM entries WHERE kind IN ('subscribe', 'library_add')").all() as Entry[];
    expect(rows.every((r) => r.time_basis === 'inferred')).toBe(true);
    const at = (kind: string, key: string) => rows.find((r) => r.kind === kind && r.dedupe_key === key)!;
    // At the start = just before the oldest dated item.
    expect(at('subscribe', ch(9)).source_time).toBe('2023-12-31T23:59:59.000Z');
    expect(at('subscribe', ch(1)).source_time).toBe('2024-01-01T00:00:00.000Z');
    // Piggyback only on a YouTube Music replay; v4 replays on www, so its save runs on its own.
    const host3 = db.prepare("SELECT id FROM entries WHERE kind = 'watch' AND video_id = ?").get(VID(3)) as { id: number };
    expect(at('library_add', VID(3)).host_id).toBe(host3.id);
    expect(at('library_add', VID(4)).host_id).toBeNull();
    expect(at('library_add', VID(8)).host_id).toBeNull();
  });

  it('subscribeAfterWatches = N waits for the Nth watch (or the last there is)', () => {
    const { db, job } = setup({ subscribeAfterWatches: 2 });
    expect(order(db, job.id)).toEqual(['sub9', 'lib8', 'w1', 'w2', 'sub1', 'w3', 'lib3', 'w5', 'w4', 'sub2', 'lib4']);
  });

  it('“at the start instead” and musicSite www', () => {
    const { db, job } = setup({ actionsAtStart: true });
    expect(order(db, job.id).slice(0, 6)).toEqual(['sub1', 'sub2', 'sub9', 'lib3', 'lib4', 'lib8']);
    updateJob(db, job.id, { settings: { ...job.settings, actionsAtStart: false, musicSite: 'www' } });
    applyPlan(db, job.id, mustGetJob(db, job.id).settings);
    const lib3 = db.prepare("SELECT host_id FROM entries WHERE kind = 'library_add' AND video_id = ?").get(VID(3)) as { host_id: number | null };
    expect(lib3.host_id).toBeNull();
  });

  it('follows the toggles: Music off → song saves at the start; subscriptions off → skipped', () => {
    const { db, job } = setup({ includeMusic: false, includeSubscriptions: false });
    expect(order(db, job.id)).toEqual(['lib3', 'lib8', 'w1', 'w2', 'w5', 'w4', 'lib4']);
    const n = db.prepare("SELECT COUNT(*) n FROM entries WHERE kind = 'subscribe' AND skip_reason = 'auto:toggle_subscriptions'").get() as { n: number };
    expect(n.n).toBe(3);
  });

  it('done actions keep their place; only pending ones move', () => {
    const { db, job } = setup();
    db.prepare("UPDATE entries SET status = 'done' WHERE kind = 'subscribe' AND channel_id = ?").run(ch(1));
    applyPlan(db, job.id, { ...job.settings, actionsAtStart: true });
    const sub1 = db.prepare("SELECT source_time FROM entries WHERE kind = 'subscribe' AND channel_id = ?").get(ch(1)) as { source_time: string };
    expect(sub1.source_time).toBe('2024-01-01T00:00:00.000Z');
  });

  it('only watch history: no actions; rules for missing files are reported', () => {
    const { db, job } = setup({}, ['history']);
    expect(order(db, job.id)).toEqual(['w1', 'w2', 'w3', 'w5', 'w4']);
    const missing = unavailableRules(availableData(db, job.id));
    expect(missing.includeSubscriptions).toEqual(['subscriptions']);
    expect(missing.includeLibrary).toEqual(['music_library']);
    expect(missing.subscribeAfterWatches).toEqual(['subscriptions']);
    expect(missing.actionsAtStart).toEqual(['subscriptions', 'music_library']);
    expect(missing.includeSearches).toEqual(['search']);
    expect(missing.includeVideos).toBeUndefined();
    expect(missing.includeMusic).toBeUndefined();
  });

  it('subscriptions without watch history go at the start', () => {
    const { db, job } = setup({}, ['subs']);
    expect(order(db, job.id)).toEqual(['sub1', 'sub2', 'sub9']);
    expect(unavailableRules(availableData(db, job.id)).subscribeAfterWatches).toEqual(['watch']);
  });

  it('estimates piggybacked saves as a couple of seconds, not an item', () => {
    const s = defaultSettings();
    expect(estimateSeconds({ library_ride: 10 }, s)).toBe(20);
    expect(estimateSeconds({ subscribe: 2, library_add: 1 }, { ...s, delayMinSec: 0, delayMaxSec: 0, hourlyCap: 0 })).toBe(16);
  });
});

describe('runner', () => {
  const ME = { loggedIn: true, datasyncId: 'acct-1||', delegatedSessionId: null, sessionIndex: 0, avatarAlt: null };
  function fake(script: (e: Entry, riders: Entry[]) => HandlerResult = (e, riders) => ({
    status: 'done',
    ms: 1,
    ...(riders.length && { riders: riders.map((r) => ({ id: r.id, result: { status: 'done' as const, ms: 1 } })) }),
  })) {
    const seen: string[] = [];
    const t: ReplayTarget & { seen: string[] } = {
      seen,
      identity: async () => ME,
      async replay(e, _s, _log, _skip, riders = []) {
        seen.push(`${e.kind}:${e.video_id ?? e.channel_id}${riders.length ? `+${riders.map((r) => r.kind).join(',')}` : ''}`);
        return script(e, riders);
      },
      close: async () => {},
    };
    return t;
  }
  const opts = { sleep: async () => {}, historySettleMs: 0 };

  it('replays in placement order; a library save rides inside its song', async () => {
    const { db, job } = setup();
    const t = fake();
    const r = await runJob(db, job.id, t, opts);
    expect(r.stop).toBe('completed');
    expect(t.seen).toEqual([
      `subscribe:${ch(9)}`,
      `library_add:${VID(8)}`,
      `watch:${VID(1)}`,
      `subscribe:${ch(1)}`,
      `watch:${VID(2)}`,
      `watch:${VID(3)}+library_add`,
      `watch:${VID(5)}`,
      `subscribe:${ch(2)}`,
      `watch:${VID(4)}`,
      `library_add:${VID(4)}`,
    ]);
    const lib3 = db.prepare("SELECT status, evidence_json FROM entries WHERE kind = 'library_add' AND video_id = ?").get(VID(3)) as {
      status: string;
      evidence_json: string;
    };
    expect(lib3.status).toBe('done');
    expect(JSON.parse(lib3.evidence_json).piggyback).toBeTypeOf('number');
  });

  it('a save the watch didn’t get to runs on its own right after', async () => {
    const { db, job } = setup();
    const t = fake(() => ({ status: 'done', ms: 1 })); // never handles riders
    await runJob(db, job.id, t, opts);
    const i = t.seen.indexOf(`watch:${VID(3)}+library_add`);
    expect(t.seen[i + 1]).toBe(`library_add:${VID(3)}`);
  });

  it('a refusal pauses the job and keeps the action pending', async () => {
    const { db, job } = setup();
    const t = fake((e) =>
      e.kind === 'subscribe' && e.channel_id === ch(1)
        ? { status: 'failed', reason: 'refused: still not subscribed after a reload (YouTube says: Subscription limit reached)', ms: 1 }
        : { status: 'done', ms: 1 },
    );
    const r = await runJob(db, job.id, t, opts);
    expect(r.stop).toBe('paused');
    const j = mustGetJob(db, job.id);
    expect(j.pause_reason).toMatch(/YouTube refused the action: .*Subscription limit reached/);
    const sub1 = db.prepare("SELECT status FROM entries WHERE kind = 'subscribe' AND channel_id = ?").get(ch(1)) as { status: string };
    expect(sub1.status).toBe('pending');
  });

  it('subscribesPerHour waits once the cap is reached', async () => {
    const { db, job } = setup({ subscribesPerHour: 1 });
    const t = fake();
    const waits: number[] = [];
    let now = Date.parse('2026-01-01T00:00:00Z');
    const r = await runJob(db, job.id, t, {
      historySettleMs: 0,
      now: () => new Date(now),
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      limit: 4,
    });
    expect(r.stop).toBe('limit');
    expect(waits.some((w) => w > 3_000_000)).toBe(true); // ~1 h wait before the second subscription
  });
});
