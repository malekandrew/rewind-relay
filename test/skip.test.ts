// M3: "Skip this one" — stop the item in progress, mark it skipped (sticky, unskippable), carry on.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HandlerResult } from '../src/engine/handlers/types.js';
import type { ReplayTarget } from '../src/engine/runner.js';
import { applyPlan } from '../src/planner/plan.js';
import { Service } from '../src/server/service.js';
import { defaultSettings, Settings } from '../src/settings.js';
import { createJob, importItems, mustGetJob, openDb, setUserSkip, updateJob, type Entry } from '../src/store/db.js';
import { parseTakeout } from '../src/takeout/parse.js';
import { VID, watch } from './fixtures/takeout.js';

const ME = { loggedIn: true, datasyncId: 'acct-1||', delegatedSessionId: null, sessionIndex: 0, avatarAlt: null };
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function setup(honourSkip = true) {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'rr-s-')), 'rr.sqlite');
  const db = openDb(dbPath);
  const job = createJob(db, 'skip', 'test');
  const s = Settings.parse({ ...defaultSettings(), spotCheckEvery: 0 });
  updateJob(db, job.id, { settings: s, expected_identity: 'acct-1|||', status: 'ready' });
  const p = parseTakeout([1, 2, 3].map((i) => watch(i, new Date(Date.UTC(2024, 0, i)).toISOString())));
  importItems(db, job.id, { filename: 'w.json', sha256: 'w', kind: p.fileKind }, p.items, {});
  applyPlan(db, job.id, s);

  const replayed: string[] = [];
  let release: () => void = () => {};
  const target: ReplayTarget = {
    identity: async () => ME,
    replay: async (e: Entry, _s, _log, skip): Promise<HandlerResult> => {
      // The middle item (VID 2) "plays" until skipped (or released).
      if (e.video_id === VID(2)) {
        await new Promise<void>((r) => {
          release = r;
          if (honourSkip) skip?.addEventListener('abort', () => r());
        });
        if (skip?.aborted) return { status: 'failed', reason: 'skipped by user', ms: 5 };
      }
      replayed.push(e.video_id!);
      return { status: 'done', ms: 1 };
    },
    history: async () => ({ state: 'on', items: [] }),
    close: async () => {},
  };
  const service = new Service({ db, dbPath, cdp: { host: '127.0.0.1', port: 1 }, makeTarget: async () => target, ensureProfile: async () => {}, runOptions: { sleep: async () => {} } });
  const entryOf = (v: string) => (db.prepare('SELECT * FROM entries WHERE job_id = ? AND video_id = ?').get(job.id, v) as Entry);
  return { db, jobId: job.id, service, replayed, entryOf, release: () => release() };
}

async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  expect(cond()).toBe(true);
}

describe('skip this one', () => {
  it('skips the item in progress and carries on with the next', async () => {
    const { db, jobId, service, replayed, entryOf } = await setup();
    await service.start(jobId);
    const mid = entryOf(VID(2));
    await until(() => service.state.entryId === mid.id);
    service.skipCurrent(jobId, mid.id);
    await until(() => !service.isBusy());
    expect(mustGetJob(db, jobId).status).toBe('completed');
    expect(replayed).toEqual([VID(1), VID(3)]); // VID 2 skipped
    expect(entryOf(VID(2))).toMatchObject({ status: 'skipped', skip_reason: 'user' });
    // Same sticky skip as the Items page: Unskip puts it back in the queue.
    expect(setUserSkip(db, jobId, [mid.id], false)).toBe(1);
    expect(entryOf(VID(2)).status).toBe('pending');
  });

  it('a late click for an item that already finished is refused', async () => {
    const { jobId, service, entryOf, release } = await setup();
    await service.start(jobId);
    const mid = entryOf(VID(2));
    await until(() => service.state.entryId === mid.id);
    expect(() => service.skipCurrent(jobId, entryOf(VID(3)).id)).toThrow(/no longer being replayed/);
    release();
    await until(() => !service.isBusy());
  });

  it('waits for the handler to let go of the browser before the next item', async () => {
    const { jobId, service, replayed, entryOf, release } = await setup(false);
    await service.start(jobId);
    const mid = entryOf(VID(2));
    await until(() => service.state.entryId === mid.id);
    service.skipCurrent(jobId, mid.id);
    await tick(30);
    expect(replayed).toEqual([VID(1)]); // nothing else started while the handler still runs
    release();
    await until(() => !service.isBusy());
    expect(entryOf(VID(2)).status).toBe('skipped');
    expect(replayed).toEqual([VID(1), VID(3)]);
  });
});
