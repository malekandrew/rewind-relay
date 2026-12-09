// The dashboard's web server (PLAN §7): REST API, live updates over SSE, the live screenshot,
// the noVNC viewer behind the same login, and the built React app.

import { existsSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { activeProfile, checkAccount, chromeUp, ensureProfile, listProfiles, PROFILE_RE, screenshotJpeg, type AccountCheck, type CdpAddr } from '../browser/chrome.js';
import { connect } from '../browser/driver.js';
import { lockHolder } from '../engine/lock.js';
import { estimateSeconds } from '../planner/estimate.js';
import { applyPlan, REPLAY_TYPES, typeOf, type ReplayType } from '../planner/plan.js';
import { PACING_PRESETS, PLAN_KEYS, Settings, unavailableRules, type PacingPreset, type Requirement } from '../settings.js';
import {
  addEvent,
  createJob,
  currentEntry,
  deleteImport,
  deleteJob,
  getEntry,
  getJob,
  hourlyCounts,
  jobStats,
  listImports,
  listJobs,
  monthlyCounts,
  queryEntries,
  recentEvents,
  retryEntries,
  setUserSkip,
  upcoming,
  updateJob,
  type Db,
  type Entry,
  type EntryStatus,
  type Job,
} from '../store/db.js';
import { importTakeoutFile, TakeoutFormatError } from '../takeout/import.js';
import { Auth } from './auth.js';
import { Notifier } from './notify.js';
import { Service, ServiceError, type Push } from './service.js';

export interface AppOptions {
  db: Db;
  service: Service;
  auth: Auth;
  cdp: CdpAddr;
  /** Built dashboard (dist/web). */
  webRoot?: string;
  /** noVNC's static files and websockify's port, for the embedded live browser. */
  novnc?: { dir: string; port: number; password: string } | null;
  /** Tests stub the browser checks. */
  checkAccount?: (cdp: CdpAddr) => Promise<AccountCheck>;
  /** Webhook notifications (System page). */
  notifier?: Notifier;
}

const JobId = z.object({ id: z.coerce.number().int().positive() });

const PUBLIC = new Set(['/api/login', '/api/logout', '/api/session']);

export async function buildApp(o: AppOptions): Promise<FastifyInstance> {
  const { db, service, auth } = o;
  const notifier = o.notifier ?? new Notifier(db);
  const app = Fastify({ logger: false, bodyLimit: 1 << 20 });

  // Takeout uploads come as the raw file body.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 1 << 30 }, (_req, body, done) =>
    done(null, body),
  );

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof ServiceError) return reply.code(err.statusCode).send({ error: err.message });
    if (err instanceof TakeoutFormatError) return reply.code(400).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    const code = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    return reply.code(code).send({ error: err.message });
  });

  // ---- auth ----------------------------------------------------------------
  const authed = (req: FastifyRequest) => auth.verify(req.headers.cookie);
  const secure = (req: FastifyRequest) => req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0]!;
    if (!(path.startsWith('/api/') || path.startsWith('/novnc/'))) return;
    if (PUBLIC.has(path) || authed(req)) return;
    return reply.code(401).send({ error: 'Sign in first' });
  });

  app.get('/api/session', async (req) => ({ authed: authed(req) }));
  app.post('/api/login', async (req, reply) => {
    const pw = (req.body as { password?: unknown } | undefined)?.password;
    if (!auth.checkPassword(pw)) {
      await new Promise((r) => setTimeout(r, 600)); // slow down guessing
      return reply.code(401).send({ error: 'Wrong password' });
    }
    reply.header('set-cookie', auth.issue(secure(req)));
    return { authed: true };
  });
  app.post('/api/logout', async (_req, reply) => {
    reply.header('set-cookie', Auth.clear());
    return { authed: false };
  });

  // ---- helpers ---------------------------------------------------------------
  const job = (req: FastifyRequest): Job => {
    const { id } = JobId.parse(req.params);
    const j = getJob(db, id);
    if (!j) throw new ServiceError(404, `No migration #${id}`);
    return j;
  };
  const notBusyWith = (j: Job, what: string) => {
    if (service.state.jobId !== null || lockHolder(dbPathOf(db))) {
      throw new ServiceError(409, `Pause the running migration before you ${what}.`);
    }
    if (j.status === 'running') throw new ServiceError(409, `Pause this migration before you ${what}.`);
  };

  const summary = (j: Job) => {
    const st = jobStats(db, j.id);
    const total = Object.values(st.byStatus).reduce((a, b) => a + b, 0);
    return {
      id: j.id,
      name: j.name,
      status: j.status,
      pause_reason: j.pause_reason,
      created_at: j.created_at,
      profile: j.profile,
      confirmed: !!j.expected_identity,
      identity: j.identity_json ? JSON.parse(j.identity_json) : null,
      counts: st.byStatus,
      total,
      firstTime: st.firstTime,
      lastTime: st.lastTime,
      reached: st.reached,
      estimateSec: estimateSeconds(pendingByKind(db, j.id), j.settings),
      live: service.state.jobId === j.id ? service.state : null,
    };
  };

  const overview = (j: Job) => {
    const st = jobStats(db, j.id);
    const pending = pendingByKind(db, j.id);
    const live = service.state.jobId === j.id ? service.state : null;
    const cur = live?.entryId ? getEntry(db, j.id, live.entryId) : currentEntry(db, j.id);
    const hourly = hourlyCounts(db, j.id);
    return {
      ...summary(j),
      settings: j.settings,
      byKindStatus: st.byKindStatus,
      bySkipReason: st.bySkipReason,
      plan: planBuckets(db, j.id),
      data: [...availableData(db, j.id)],
      unavailable: unavailableRules(availableData(db, j.id)),
      types: typeCounts(db, j.id, j.settings),
      imports: listImports(db, j.id),
      estimateNonstopSec: estimateSeconds(pending, { ...j.settings, hourlyCap: 0, dailyCap: 0, quietHours: null }),
      current: cur ? entryView(cur) : null,
      next: upcoming(db, j.id, 1).map(entryView)[0] ?? null,
      hourly,
      last24h: hourly.reduce((a, b) => a + b, 0),
      recent: recentEvents(db, j.id, 8),
    };
  };

  // ---- system ------------------------------------------------------------------
  app.get('/api/system', async () => {
    const chrome = await chromeUp(o.cdp);
    const dbOk = (() => {
      try {
        db.prepare('SELECT 1').get();
        return true;
      } catch {
        return false;
      }
    })();
    return {
      chrome: { ...chrome, profile: activeProfile() },
      liveView: !!o.novnc,
      database: dbOk,
      runner: service.state,
      cliRunner: lockHolder(dbPathOf(db)) !== null && service.state.phase === 'idle',
      notifications: { on: !!notifier.config().url, last: notifier.last },
    };
  });

  // ---- notifications -----------------------------------------------------------
  app.get('/api/notifications', async () => ({ ...notifier.config(), last: notifier.last }));
  app.put('/api/notifications', async (req) => ({ ...notifier.save(req.body), last: notifier.last }));
  app.post('/api/notifications/test', async () => {
    if (!notifier.config().url) throw new ServiceError(400, 'Add a webhook URL first.');
    const r = await notifier.send(
      { event: 'test', title: 'Rewind Relay: test notification', message: 'Notifications work. You’ll hear from the server when a migration pauses itself or finishes.' },
      true,
    );
    if (!r?.ok) throw new ServiceError(502, `Not delivered: ${r?.error ?? 'unknown error'}`);
    return { last: r };
  });

  app.get('/api/profiles', async () => ({ profiles: listProfiles(), active: activeProfile() }));

  // ---- jobs --------------------------------------------------------------------
  app.get('/api/jobs', async () => ({ jobs: listJobs(db).map(summary) }));

  app.post('/api/jobs', async (req) => {
    const b = z
      .object({ name: z.string().trim().min(1).max(100), profile: z.string().regex(PROFILE_RE).optional() })
      .parse(req.body);
    if (listJobs(db).some((j) => j.name === b.name)) throw new ServiceError(409, 'A migration with that name already exists.');
    const profile = b.profile ?? `m-${Date.now().toString(36)}`;
    const j = createJob(db, b.name, profile);
    service.notify(j.id);
    return overview(j);
  });

  app.get('/api/jobs/:id', async (req) => overview(job(req)));

  app.patch('/api/jobs/:id', async (req) => {
    const j = job(req);
    const b = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        profile: z.string().regex(PROFILE_RE).optional(),
        preset: z.enum(Object.keys(PACING_PRESETS) as [PacingPreset, ...PacingPreset[]]).optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(req.body);
    if (b.name && b.name !== j.name) {
      if (listJobs(db).some((x) => x.name === b.name && x.id !== j.id)) throw new ServiceError(409, 'A migration with that name already exists.');
      updateJob(db, j.id, { name: b.name });
    }
    if (b.profile && b.profile !== j.profile) {
      notBusyWith(j, 'change its browser profile');
      db.prepare('UPDATE jobs SET profile = ?, expected_identity = NULL, identity_json = NULL WHERE id = ?').run(b.profile, j.id);
    }
    if (b.settings || b.preset) {
      const unknown = Object.keys(b.settings ?? {}).filter((k) => !(k in Settings.shape));
      if (unknown.length) throw new ServiceError(400, `Unknown setting(s): ${unknown.join(', ')}`);
      const next = Settings.parse({ ...j.settings, ...(b.preset ? PACING_PRESETS[b.preset] : {}), ...b.settings });
      updateJob(db, j.id, { settings: next });
      if (PLAN_KEYS.some((k) => next[k] !== j.settings[k])) applyPlan(db, j.id, next);
    }
    service.notify(j.id);
    return overview(getJob(db, j.id)!);
  });

  app.delete('/api/jobs/:id', async (req) => {
    const j = job(req);
    if (service.state.jobId === j.id || j.status === 'running') throw new ServiceError(409, 'Pause this migration first.');
    deleteJob(db, j.id);
    service.notify(j.id);
    return { deleted: true };
  });

  // ---- import ------------------------------------------------------------------
  app.post('/api/jobs/:id/imports', async (req) => {
    const j = job(req);
    const q = z
      .object({ filename: z.string().min(1).max(200), since: z.string().optional(), until: z.string().optional() })
      .parse(req.query);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ServiceError(400, 'Send the file as the request body (application/octet-stream).');
    const r = importTakeoutFile(db, j.id, req.body, q.filename, { since: q.since, until: q.until });
    addEvent(db, j.id, 'info', r.duplicateFile ? `${q.filename}: already imported` : `imported ${q.filename}: ${r.added} added, ${r.alreadyPresent} already present`);
    service.notify(j.id);
    return { result: r, job: overview(getJob(db, j.id)!) };
  });

  app.get('/api/jobs/:id/months', async (req) => ({ months: monthlyCounts(db, job(req).id) }));

  app.delete('/api/jobs/:id/imports/:importId', async (req) => {
    const j = job(req);
    const { importId } = z.object({ importId: z.coerce.number().int() }).parse(req.params);
    notBusyWith(j, 'remove a file');
    const r = deleteImport(db, j.id, importId);
    if (!r.deleted) throw new ServiceError(409, r.reason ?? 'No such file');
    applyPlan(db, j.id, j.settings);
    service.notify(j.id);
    return overview(getJob(db, j.id)!);
  });

  // ---- entries -----------------------------------------------------------------
  app.get('/api/jobs/:id/entries', async (req) => {
    const j = job(req);
    const q = z
      .object({
        status: z.enum(['pending', 'in_progress', 'done', 'skipped', 'failed']).optional(),
        kind: z.enum(['watch', 'search', 'post', 'other', 'subscribe', 'library_add']).optional(),
        source: z.enum(['youtube', 'music']).optional(),
        q: z.string().max(200).optional(),
        offset: z.coerce.number().int().min(0).default(0),
        limit: z.coerce.number().int().min(1).max(200).default(30),
      })
      .parse(req.query);
    const r = queryEntries(db, j.id, { status: q.status as EntryStatus | undefined, kind: q.kind, source: q.source, q: q.q }, q.offset, q.limit);
    return { ...r, rows: r.rows.map(entryView), offset: q.offset, limit: q.limit };
  });

  app.post('/api/jobs/:id/entries/:action', async (req) => {
    const j = job(req);
    const { action } = z.object({ action: z.enum(['skip', 'unskip', 'retry']) }).parse(req.params);
    const b = z.object({ ids: z.array(z.number().int()).max(10_000).optional(), allFailed: z.boolean().optional() }).parse(req.body ?? {});
    let n = 0;
    if (action === 'retry') n = retryEntries(db, j.id, b.allFailed ? 'failed' : (b.ids ?? []));
    else n = setUserSkip(db, j.id, b.ids ?? [], action === 'skip');
    if (action !== 'skip') applyPlan(db, j.id, j.settings); // an unskipped/retried item may now be a duplicate
    if (n && action !== 'skip' && j.status === 'completed') updateJob(db, j.id, { status: 'ready' });
    if (n) addEvent(db, j.id, 'info', `${action === 'retry' ? 're-queued' : action === 'skip' ? 'skipped' : 'unskipped'} ${n} item(s) from the dashboard`);
    service.notify(j.id);
    return { changed: n };
  });

  app.get('/api/jobs/:id/events', async (req) => {
    const j = job(req);
    const q = z.object({ before: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return { events: recentEvents(db, j.id, q.limit, q.before) };
  });

  // ---- run control -------------------------------------------------------------
  app.post('/api/jobs/:id/start', async (req) => {
    const j = job(req);
    if (lockHolder(dbPathOf(db)) && service.state.phase === 'idle')
      throw new ServiceError(409, 'A command-line run (rr run) is active. Stop it first.');
    await service.start(j.id);
    return summary(getJob(db, j.id)!);
  });

  app.post('/api/jobs/:id/skip-current', async (req) => {
    const j = job(req);
    const { entryId } = z.object({ entryId: z.number().int().positive() }).parse(req.body);
    service.skipCurrent(j.id, entryId);
    return { ok: true };
  });

  app.post('/api/jobs/:id/pause', async (req) => {
    const j = job(req);
    void service.pause(j.id); // returns once the current item is finished; the UI follows over SSE
    return summary(getJob(db, j.id)!);
  });

  // ---- browser + account ------------------------------------------------------
  /** Show this migration's Chrome profile in the live browser (restarts Chrome if needed). */
  app.post('/api/jobs/:id/browser', async (req) => {
    const j = job(req);
    if (service.state.jobId === j.id) return { profile: j.profile }; // already running in it
    notBusyWith(j, 'switch the browser');
    await ensureProfile(o.cdp, j.profile);
    return { profile: j.profile };
  });

  app.post('/api/jobs/:id/account/check', async (req) => {
    const j = job(req);
    notBusyWith(j, 'check the account');
    await ensureProfile(o.cdp, j.profile);
    return await (o.checkAccount ?? checkAccount)(o.cdp);
  });

  app.post('/api/jobs/:id/account/confirm', async (req) => {
    const j = job(req);
    notBusyWith(j, 'change the account');
    await ensureProfile(o.cdp, j.profile);
    const c = await (o.checkAccount ?? checkAccount)(o.cdp);
    if (!c.signedIn || !c.identityKey) throw new ServiceError(400, 'Nobody is signed in to YouTube in the live browser.');
    const { identityKey } = z.object({ identityKey: z.string().optional() }).parse(req.body ?? {});
    if (identityKey && identityKey !== c.identityKey) throw new ServiceError(409, 'The signed-in account changed. Check again.');
    const info = { email: c.email, channelName: c.channelName, brand: c.brand, avatarUrl: c.avatarUrl, confirmedAt: new Date().toISOString() };
    updateJob(db, j.id, {
      expected_identity: c.identityKey,
      identity_json: JSON.stringify(info),
      ...(j.status === 'draft' && { status: 'ready' as const }),
      ...(j.status === 'paused' && j.pause_reason?.startsWith('Wrong account') && { pause_reason: 'Account re-confirmed: ready to resume' }),
    });
    addEvent(db, j.id, 'info', `account confirmed: ${c.email ?? c.identityKey}${c.channelName ? ` (${c.channelName})` : ''}`);
    service.notify(j.id);
    return overview(getJob(db, j.id)!);
  });

  /** Opens a URL in the live browser (the paused screen's "sign back in" flow). */
  app.post('/api/jobs/:id/browser/open', async (req) => {
    const j = job(req);
    notBusyWith(j, 'use the browser');
    const { url } = z.object({ url: z.enum([
        'https://www.youtube.com/',
        'https://accounts.google.com/',
        'https://www.youtube.com/feed/history',
        'https://myactivity.google.com/activitycontrols/youtube',
      ]) }).parse(req.body);
    await ensureProfile(o.cdp, j.profile);
    const d = await connect(o.cdp);
    try {
      await d.navigate(url).catch(() => undefined);
    } finally {
      await d.close();
    }
    return { ok: true };
  });

  // ---- live screenshot ---------------------------------------------------------
  let shot: { at: number; buf: Buffer } | null = null;
  let shooting: Promise<Buffer> | null = null;
  app.get('/api/screenshot', async (_req, reply) => {
    if (!shot || Date.now() - shot.at > 1500) {
      shooting ??= screenshotJpeg(o.cdp).finally(() => (shooting = null));
      try {
        shot = { at: Date.now(), buf: await shooting };
      } catch (e) {
        throw new ServiceError(503, `No screenshot: ${(e as Error).message}`);
      }
    }
    return reply.header('cache-control', 'no-store').type('image/jpeg').send(shot.buf);
  });

  // ---- live updates (SSE) ------------------------------------------------------
  app.get('/api/stream', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const send = (p: Push) => res.write(`data: ${JSON.stringify(p)}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    service.on('push', send);
    req.raw.on('close', () => {
      clearInterval(ping);
      service.off('push', send);
    });
  });

  // ---- live browser (noVNC) behind the dashboard login ----------------------------
  if (o.novnc && existsSync(o.novnc.dir)) {
    const nv = o.novnc;
    await app.register(fastifyStatic, { root: nv.dir, prefix: '/novnc/', decorateReply: false });
    // The password goes in the URL fragment, which never leaves the browser.
    app.get('/api/vnc', async () => ({
      url: `/novnc/vnc.html#autoconnect=1&resize=scale&reconnect=1&show_dot=1&path=websockify&password=${encodeURIComponent(nv.password)}`,
    }));
    app.server.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/websockify') || !auth.verify(req.headers.cookie)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
        return;
      }
      const up = netConnect(nv.port, '127.0.0.1', () => {
        let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
        for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
        up.write(raw + '\r\n');
        if (head.length) up.write(head);
        up.pipe(socket).pipe(up);
      });
      const end = () => {
        up.destroy();
        socket.destroy();
      };
      up.on('error', end);
      socket.on('error', end);
    });
  } else {
    app.get('/api/vnc', async () => ({ url: null }));
  }

  // ---- the dashboard -------------------------------------------------------------
  const webRoot = o.webRoot ?? fileURLToPath(new URL('../web/', import.meta.url));
  if (existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot, prefix: '/', wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      // Client-side routes get the app; a missing file (e.g. a stale asset) is a real 404.
      if (req.method !== 'GET' || path.startsWith('/api/') || path.startsWith('/novnc/') || /\.[a-z0-9]+$/i.test(path))
        return reply.code(404).send({ error: 'Not found' });
      return reply.type('text/html').sendFile('index.html'); // client-side routes
    });
  }

  return app;
}

// ---- views -------------------------------------------------------------------------

function dbPathOf(db: Db): string {
  return db.name;
}

export function entryView(e: Entry) {
  let evidence: unknown = null;
  try {
    evidence = e.evidence_json ? JSON.parse(e.evidence_json) : null;
  } catch {
    /* keep null */
  }
  return {
    id: e.id,
    seq: e.seq,
    kind: e.kind,
    source: e.source,
    source_time: e.source_time,
    video_id: e.video_id,
    query: e.query,
    post_id: e.post_id,
    title: e.title,
    channel: e.channel,
    channel_id: e.channel_id,
    time_basis: e.time_basis,
    host_id: e.host_id,
    status: e.status,
    skip_reason: e.skip_reason,
    attempts: e.attempts,
    last_error: e.last_error,
    finished_at: e.finished_at,
    evidence,
  };
}

function pendingByKind(db: Db, jobId: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of db
    .prepare(
      `SELECT CASE WHEN kind = 'watch' AND source = 'music' THEN 'watch_music'
                   WHEN kind = 'library_add' AND host_id IS NOT NULL THEN 'library_ride' ELSE kind END k, COUNT(*) n
       FROM entries WHERE job_id = ? AND status IN ('pending', 'in_progress') GROUP BY k`,
    )
    .all(jobId) as { k: string; n: number }[])
    out[r.k] = r.n;
  return out;
}

/** Rules → What to replay: per type, what's done, what's left, and (when the type is off) how
 *  many items it would add (unique items, approximately, in unique mode). */
function typeCounts(db: Db, jobId: number, st: Settings) {
  const out = Object.fromEntries(REPLAY_TYPES.map((t) => [t, { done: 0, left: 0, failed: 0, off: 0 }])) as Record<
    ReplayType,
    { done: number; left: number; failed: number; off: number }
  >;
  const rows = db
    .prepare(
      `SELECT kind, source, status, skip_reason, COUNT(*) n, COUNT(DISTINCT dedupe_key) u FROM entries
       WHERE job_id = ? AND import_skip IS NULL GROUP BY kind, source, status, skip_reason`,
    )
    .all(jobId) as { kind: string; source: string; status: string; skip_reason: string | null; n: number; u: number }[];
  for (const r of rows) {
    const t = typeOf(r);
    if (!t) continue;
    const c = out[t];
    if (r.status === 'done') c.done += r.n;
    else if (r.status === 'pending' || r.status === 'in_progress') c.left += r.n;
    else if (r.status === 'failed') c.failed += r.n;
    else if (r.skip_reason?.startsWith('auto:toggle_')) {
      const unique =
        r.kind === 'post' || r.kind === 'subscribe' || r.kind === 'library_add' || (r.kind === 'watch' ? st.videos : st.searches) === 'unique';
      c.off += unique && r.u ? r.u : r.n;
    }
  }
  return out;
}

/** Items the plan replays (pending, in progress, done or failed), by bucket: the Rules preview. */
function planBuckets(db: Db, jobId: number) {
  const out = { videos: 0, music: 0, posts: 0, searches: 0, subscriptions: 0, library: 0, libraryRides: 0 };
  for (const r of db
    .prepare(
      "SELECT kind, source, COUNT(*) n FROM entries WHERE job_id = ? AND status IN ('pending', 'in_progress', 'done', 'failed') GROUP BY kind, source",
    )
    .all(jobId) as { kind: string; source: string; n: number }[]) {
    if (r.kind === 'subscribe') out.subscriptions += r.n;
    else if (r.kind === 'library_add') out.library += r.n;
    else if (r.kind === 'watch') out[r.source === 'music' ? 'music' : 'videos'] += r.n;
    else if (r.kind === 'post') out.posts += r.n;
    else if (r.kind === 'search') out.searches += r.n;
  }
  out.libraryRides = (
    db.prepare("SELECT COUNT(*) n FROM entries WHERE job_id = ? AND kind = 'library_add' AND host_id IS NOT NULL AND status = 'pending'").get(jobId) as {
      n: number;
    }
  ).n;
  return out;
}

/** What the migration's files hold, for the rules that need it (PLAN §12.5). */
export function availableData(db: Db, jobId: number): Set<Requirement> {
  const have = new Set<Requirement>();
  for (const r of db
    .prepare('SELECT DISTINCT kind, source FROM entries WHERE job_id = ? AND import_skip IS NULL')
    .all(jobId) as { kind: string; source: string }[]) {
    if (r.kind === 'watch') have.add(r.source === 'music' ? 'watch:music' : 'watch').add('watch');
    else if (r.kind === 'search') have.add(r.source === 'music' ? 'search:music' : 'search').add('search');
    else if (r.kind === 'post') have.add('post');
    else if (r.kind === 'subscribe') have.add('subscriptions');
    else if (r.kind === 'library_add') have.add('music_library');
  }
  return have;
}
