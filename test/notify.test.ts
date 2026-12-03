// M3: webhook notifications (PLAN §7) — formats, switches, failures, and when the service sends.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HistoryPage } from '../src/browser/page.js';
import type { HandlerResult } from '../src/engine/handlers/types.js';
import type { ReplayTarget } from '../src/engine/runner.js';
import { applyPlan } from '../src/planner/plan.js';
import { Notifier } from '../src/server/notify.js';
import { Service } from '../src/server/service.js';
import { defaultSettings, Settings } from '../src/settings.js';
import { createJob, importItems, mustGetJob, openDb, recentEvents, updateJob, type Db } from '../src/store/db.js';
import { parseTakeout } from '../src/takeout/parse.js';
import { watch } from './fixtures/takeout.js';

interface Sent {
  url: string;
  init: RequestInit;
}

function notifier(db: Db, status = 200) {
  const sent: Sent[] = [];
  const n = new Notifier(db, {
    fetch: async (url, init) => {
      sent.push({ url, init });
      return { ok: status < 300, status };
    },
  });
  return { n, sent };
}

describe('notifier', () => {
  it('does nothing until a URL is set; RR_NOTIFY_URL is the default', async () => {
    const db = openDb(':memory:');
    const { n, sent } = notifier(db);
    expect(await n.send({ event: 'paused', title: 't', message: 'm' })).toBeNull();
    expect(sent).toEqual([]);
    expect(new Notifier(db, { envUrl: 'https://ntfy.example/topic' }).config()).toMatchObject({ url: 'https://ntfy.example/topic', format: 'ntfy' });
  });

  it('ntfy format: text body, title/priority/tags headers', async () => {
    const db = openDb(':memory:');
    const { n, sent } = notifier(db);
    n.save({ url: 'https://ntfy.example/topic' });
    await n.send({ event: 'paused', title: 'Rewind Relay: “a” paused', message: 'Signed out of YouTube.' });
    expect(sent[0]!.url).toBe('https://ntfy.example/topic');
    expect(sent[0]!.init.body).toBe('Signed out of YouTube.');
    expect(sent[0]!.init.headers).toMatchObject({ Title: 'Rewind Relay: ?a? paused', Priority: 'high', Tags: 'warning' });
    expect(n.last).toMatchObject({ ok: true, event: 'paused' });
  });

  it('json format for Home Assistant and similar', async () => {
    const db = openDb(':memory:');
    const { n, sent } = notifier(db);
    n.save({ url: 'http://ha.local:8123/api/webhook/x', format: 'json' });
    await n.send({ event: 'completed', title: 'T', message: 'M', jobId: 3, jobName: 'j' });
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ title: 'T', message: 'M', event: 'completed', jobId: 3, jobName: 'j' });
  });

  it('respects the per-event switches (a test always sends)', async () => {
    const db = openDb(':memory:');
    const { n, sent } = notifier(db);
    n.save({ url: 'https://x.example/', onPause: false, onFinish: false });
    await n.send({ event: 'paused', title: '', message: '' });
    await n.send({ event: 'completed', title: '', message: '' });
    expect(sent).toHaveLength(0);
    await n.send({ event: 'test', title: '', message: '' }, true);
    expect(sent).toHaveLength(1);
  });

  it('records failures instead of throwing', async () => {
    const db = openDb(':memory:');
    const { n } = notifier(db, 500);
    n.save({ url: 'https://x.example/' });
    expect(await n.send({ event: 'paused', title: '', message: '' })).toMatchObject({ ok: false, error: 'HTTP 500' });
    const boom = new Notifier(db, {
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(await boom.send({ event: 'paused', title: '', message: '' })).toMatchObject({ ok: false, error: 'ECONNREFUSED' });
  });

  it('rejects a URL that is not http(s)', () => {
    const { n } = notifier(openDb(':memory:'));
    expect(() => n.save({ url: 'file:///etc/passwd' })).toThrow();
  });
});

// ---- from the service --------------------------------------------------------------

const ME = { loggedIn: true, datasyncId: 'acct-1||', delegatedSessionId: null, sessionIndex: 0, avatarAlt: null };

async function run(history: HistoryPage['state'], userPause = false) {
  const dir = mkdtempSync(join(tmpdir(), 'rr-n-'));
  const dbPath = join(dir, 'rr.sqlite');
  const db = openDb(dbPath);
  const job = createJob(db, 'my run', 'test');
  const s = Settings.parse(defaultSettings());
  updateJob(db, job.id, { settings: s, expected_identity: 'acct-1|||', status: 'ready' });
  const p = parseTakeout([1, 2, 3].map((i) => watch(i, new Date(Date.UTC(2024, 0, i)).toISOString())));
  importItems(db, job.id, { filename: 'w.json', sha256: 'w', kind: p.fileKind }, p.items, {});
  applyPlan(db, job.id, s);

  const { n, sent } = notifier(db);
  n.save({ url: 'https://ntfy.example/t' });
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const target: ReplayTarget = {
    identity: async () => ME,
    replay: async (): Promise<HandlerResult> => {
      if (userPause) await gate;
      return { status: 'done', ms: 1 };
    },
    history: async () => ({ state: history, items: [] }),
    close: async () => {},
  };
  const service = new Service({ db, dbPath, cdp: { host: '127.0.0.1', port: 1 }, makeTarget: async () => target, ensureProfile: async () => {}, runOptions: { sleep: async () => {} }, notifier: n });
  await service.start(job.id);
  if (userPause) {
    const p = service.pause(job.id);
    release();
    await p;
  }
  // Wait for the runner and the (async) send.
  for (let i = 0; i < 50 && service.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 20));
  return { db, jobId: job.id, sent };
}

describe('service notifications', () => {
  it('a job that pauses itself sends one, with the reason', async () => {
    const { db, jobId, sent } = await run('off');
    expect(mustGetJob(db, jobId).status).toBe('paused');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.init.headers).toMatchObject({ Title: 'Rewind Relay: ?my run? paused', Priority: 'high' });
    expect(String(sent[0]!.init.body)).toMatch(/^Watch history is paused on this account\. Fix it, then press Resume/);
  });

  it('a finished job sends one with the counts', async () => {
    const { db, jobId, sent } = await run('on');
    expect(mustGetJob(db, jobId).status).toBe('completed');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.init.body).toBe('3 replayed.');
  });

  it('the user’s own Pause sends nothing', async () => {
    const { db, jobId, sent } = await run('on', true);
    expect(mustGetJob(db, jobId).pause_reason).toBe('Stopped by user');
    expect(sent).toHaveLength(0);
    expect(recentEvents(db, jobId, 50).some((e) => /notification/.test(e.message))).toBe(false);
  });
});
