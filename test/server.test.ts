// M2 service: auth, the whole dashboard flow over the API (create → upload → rules → confirm
// account → start → pause → entries), with a fake browser.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AccountCheck } from '../src/browser/chrome.js';
import type { HandlerResult } from '../src/engine/handlers/types.js';
import type { ReplayTarget } from '../src/engine/runner.js';
import { Auth } from '../src/server/auth.js';
import { buildApp } from '../src/server/app.js';
import { Service, type Push } from '../src/server/service.js';
import { getJob, openDb, updateJob } from '../src/store/db.js';
import { SEARCH_FILE, WATCH_FILE } from './fixtures/takeout.js';

const ACCOUNT: AccountCheck = {
  signedIn: true,
  identityKey: 'acct-1|||',
  email: 'someone@example.com',
  channelName: null,
  brand: false,
  avatarUrl: null,
  history: 'on',
};

async function setup(opts: { itemMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rr-'));
  const dbPath = join(dir, 'rr.sqlite');
  const db = openDb(dbPath);
  const replayed: string[] = [];
  const fake: ReplayTarget = {
    identity: async () => ({ loggedIn: true, datasyncId: 'acct-1||', delegatedSessionId: null, sessionIndex: 0, avatarAlt: null }),
    replay: async (e, _s, log): Promise<HandlerResult> => {
      log('step one');
      await new Promise((r) => setTimeout(r, opts.itemMs ?? 1));
      replayed.push(e.video_id ?? e.query ?? '');
      return { status: 'done', ms: 1, evidence: { ok: true } };
    },
    close: async () => {},
  };
  const service = new Service({
    db,
    dbPath,
    cdp: { host: '127.0.0.1', port: 1 },
    makeTarget: async () => fake,
    ensureProfile: async () => {},
    runOptions: { sleep: async () => {} },
  });
  const app = await buildApp({
    db,
    service,
    auth: new Auth('hunter22'),
    cdp: { host: '127.0.0.1', port: 1 },
    webRoot: join(dir, 'no-web'),
    novnc: null,
    checkAccount: async () => ACCOUNT,
  });
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'hunter22' } });
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const api = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => {
    const r = await app.inject({ method, url, headers: { cookie }, ...(payload !== undefined && { payload: payload as object }) });
    return { status: r.statusCode, body: r.json() };
  };
  const upload = (id: number, name: string, data: unknown) =>
    app.inject({
      method: 'POST',
      url: `/api/jobs/${id}/imports?filename=${name}`,
      headers: { cookie, 'content-type': 'application/octet-stream' },
      payload: Buffer.from(JSON.stringify(data)),
    });
  return { app, db, service, api, upload, replayed, cookie };
}

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

describe('auth', () => {
  it('rejects the API without a session and a wrong password', async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    expect((await app.inject({ method: 'GET', url: '/api/jobs' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'nope' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/session' })).json()).toEqual({ authed: false });
    expect((await app.inject({ method: 'GET', url: '/api/jobs', headers: { cookie: 'rr_session=9999999999.forged' } })).statusCode).toBe(401);
  });

  it('expires sessions', () => {
    const a = new Auth('pw');
    const cookie = a.issue(false, 0).split(';')[0];
    expect(a.verify(cookie, 1000)).toBe(true);
    expect(a.verify(cookie, 31 * 24 * 3600 * 1000)).toBe(false);
    expect(new Auth('pw').verify(cookie, 1000)).toBe(false); // other key
  });
});

describe('dashboard flow', () => {
  it('create → upload → rules → confirm → start → completed', async () => {
    const { app, api, upload, service, replayed, db } = await setup();
    cleanup = () => app.close();

    const created = await api('POST', '/api/jobs', { name: 'Old → New' });
    expect(created.status).toBe(200);
    const id = created.body.id as number;
    expect(created.body.status).toBe('draft');
    expect((await api('POST', '/api/jobs', { name: 'Old → New' })).status).toBe(409);

    const w = await upload(id, 'watch-history.json', WATCH_FILE);
    expect(w.statusCode).toBe(200);
    expect(w.json().result.counts).toMatchObject({ watch: 4, 'watch:music': 1, post: 1, 'auto:ad': 1, 'auto:removed': 1 });
    expect((await upload(id, 'search-history.json', SEARCH_FILE)).statusCode).toBe(200);
    expect((await upload(id, 'search-history.json', SEARCH_FILE)).json().result.duplicateFile).toBe(true);
    const html = await app.inject({
      method: 'POST',
      url: `/api/jobs/${id}/imports?filename=watch-history.html`,
      headers: { cookie: (await setupCookie(app)), 'content-type': 'application/octet-stream' },
      payload: Buffer.from('<html><body>…</body></html>'),
    });
    expect(html.statusCode).toBe(400);
    expect(html.json().error).toMatch(/HTML version/);

    let ov = (await api('GET', `/api/jobs/${id}`)).body;
    const before = ov.plan;
    expect(ov.imports).toHaveLength(2);

    // Rules: turning Music off re-plans; unknown settings are refused; presets apply.
    ov = (await api('PATCH', `/api/jobs/${id}`, { settings: { includeMusic: false } })).body;
    expect(ov.plan.music).toBe(0);
    expect(ov.plan.videos).toBe(before.videos);
    expect((await api('PATCH', `/api/jobs/${id}`, { settings: { nope: 1 } })).status).toBe(400);
    ov = (await api('PATCH', `/api/jobs/${id}`, { preset: 'cautious' })).body;
    expect(ov.settings).toMatchObject({ delayMinSec: 2, hourlyCap: 200, includeMusic: false });

    // Can't start before the account is confirmed.
    expect((await api('POST', `/api/jobs/${id}/start`)).status).toBe(400);
    expect((await api('POST', `/api/jobs/${id}/account/check`)).body).toMatchObject({ signedIn: true, history: 'on' });
    ov = (await api('POST', `/api/jobs/${id}/account/confirm`, { identityKey: 'acct-1|||' })).body;
    expect(ov).toMatchObject({ status: 'ready', confirmed: true, identity: { email: 'someone@example.com' } });
    expect((await api('POST', `/api/jobs/${id}/account/confirm`, { identityKey: 'other||' })).status).toBe(409);

    const pushes: Push[] = [];
    service.on('push', (p) => pushes.push(p));
    expect((await api('POST', `/api/jobs/${id}/start`)).status).toBe(200);
    await waitUntil(() => getJob(db, id)!.status === 'completed');
    await waitUntil(() => !service.isBusy());
    expect(replayed.length).toBe(ov.plan.videos + ov.plan.searches + ov.plan.posts);
    expect(pushes.some((p) => p.type === 'step')).toBe(true);
    expect(pushes.some((p) => p.type === 'item')).toBe(true);

    ov = (await api('GET', `/api/jobs/${id}`)).body;
    expect(ov.counts.pending ?? 0).toBe(0);
    expect(ov.last24h).toBeGreaterThan(0);
    expect(ov.recent.length).toBeGreaterThan(0);

    // What to replay: Music was off, so its items wait; turning it on later reopens the job
    // and leaves what's done alone.
    expect(ov.types.music).toMatchObject({ done: 0, left: 0 });
    expect(ov.types.music.off).toBeGreaterThan(0);
    expect(ov.types.music_searches.done).toBeGreaterThan(0); // its own switch, still on
    const doneBefore = ov.counts.done;
    ov = (await api('PATCH', `/api/jobs/${id}`, { settings: { includeMusic: true } })).body;
    expect(ov.status).toBe('ready');
    expect(ov.types.music.left).toBeGreaterThan(0);
    expect(ov.counts.done).toBe(doneBefore);
    // Turning videos off: pending videos wait, done ones stay done.
    ov = (await api('PATCH', `/api/jobs/${id}`, { settings: { includeVideos: false } })).body;
    expect(ov.types.videos.left).toBe(0);
    expect(ov.types.videos.done).toBeGreaterThan(0);
  });

  it('entries: filters, search, skip / unskip / retry', async () => {
    const { app, api, upload, db } = await setup();
    cleanup = () => app.close();
    const id = (await api('POST', '/api/jobs', { name: 'e' })).body.id;
    await upload(id, 'watch-history.json', WATCH_FILE);
    await upload(id, 'search-history.json', SEARCH_FILE);

    const all = (await api('GET', `/api/jobs/${id}/entries?limit=200`)).body;
    expect(all.total).toBe(all.rows.length);
    const searches = (await api('GET', `/api/jobs/${id}/entries?kind=search`)).body;
    expect(searches.rows.every((r: { kind: string }) => r.kind === 'search')).toBe(true);
    const music = (await api('GET', `/api/jobs/${id}/entries?source=music&kind=watch`)).body;
    expect(music.total).toBe(1);
    const found = (await api('GET', `/api/jobs/${id}/entries?q=cats`)).body;
    expect(found.rows[0].query.toLowerCase()).toContain('cats');
    expect((await api('GET', `/api/jobs/${id}/entries?q=${encodeURIComponent('100%_')}`)).body.total).toBe(0);

    const pending = (await api('GET', `/api/jobs/${id}/entries?status=pending`)).body;
    const target = pending.rows[0].id as number;
    expect((await api('POST', `/api/jobs/${id}/entries/skip`, { ids: [target] })).body.changed).toBe(1);
    expect((await api('GET', `/api/jobs/${id}/entries?status=skipped&limit=200`)).body.rows.find((r: { id: number }) => r.id === target).skip_reason).toBe('user');
    expect((await api('POST', `/api/jobs/${id}/entries/unskip`, { ids: [target] })).body.changed).toBe(1);

    db.prepare("UPDATE entries SET status = 'failed', last_error = 'x' WHERE id = ?").run(target);
    expect((await api('POST', `/api/jobs/${id}/entries/retry`, { allFailed: true })).body.changed).toBe(1);
    expect(pending.byStatus.pending).toBeGreaterThan(0);
  });

  it('pause stops after the current item; shutdown leaves it to resume on boot', async () => {
    const { app, api, upload, service, db } = await setup({ itemMs: 30 });
    cleanup = () => app.close();
    const id = (await api('POST', '/api/jobs', { name: 'p' })).body.id;
    await upload(id, 'watch-history.json', WATCH_FILE);
    await api('POST', `/api/jobs/${id}/account/confirm`, {});

    await api('POST', `/api/jobs/${id}/start`);
    await waitUntil(() => service.state.entryId !== null);
    await service.pause(id);
    expect(getJob(db, id)).toMatchObject({ status: 'paused', pause_reason: 'Stopped by user' });
    expect((await api('GET', `/api/jobs/${id}/entries?status=in_progress`)).body.total).toBe(0);

    // A second job can't start while one runs.
    const other = (await api('POST', '/api/jobs', { name: 'q' })).body.id;
    updateJob(db, other, { expected_identity: 'acct-1|||' });
    await api('POST', `/api/jobs/${id}/start`);
    expect((await api('POST', `/api/jobs/${other}/start`)).status).toBe(409);

    await service.shutdown();
    expect(getJob(db, id)!.status).toBe('running'); // resumes on the next boot

    const again = new Service({
      db,
      dbPath: db.name,
      cdp: { host: '127.0.0.1', port: 1 },
      makeTarget: async () => ({
        identity: async () => ({ loggedIn: true, datasyncId: 'acct-1||', delegatedSessionId: null, sessionIndex: 0, avatarAlt: null }),
        replay: async () => ({ status: 'done', ms: 1 }),
        close: async () => {},
      }),
      ensureProfile: async () => {},
      runOptions: { sleep: async () => {} },
    });
    await again.resumeOnBoot();
    await waitUntil(() => getJob(db, id)!.status === 'completed');
  });
});

async function setupCookie(app: Awaited<ReturnType<typeof buildApp>>) {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'hunter22' } });
  return String(r.headers['set-cookie']).split(';')[0]!;
}

async function waitUntil(fn: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}
