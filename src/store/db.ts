// SQLite store (PLAN §4). One file on the /data volume; every state change is one commit.

import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import type { Item, Kind, Source } from '../takeout/parse.js';
import { defaultSettings, Settings } from '../settings.js';

export type Db = Database.Database;
export type JobStatus = 'draft' | 'ready' | 'running' | 'paused' | 'completed';
export type EntryStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';

export interface Job {
  id: number;
  name: string;
  created_at: string;
  status: JobStatus;
  settings: Settings;
  profile: string;
  expected_identity: string | null;
  /** What the user confirmed on the Account step: name, handle, avatar (JSON). */
  identity_json: string | null;
  pause_reason: string | null;
  /** Last passed history spot check: videos finished before this were seen in YouTube history. */
  history_checked_at: string | null;
}

export interface Entry {
  id: number;
  job_id: number;
  import_id: number;
  kind: Kind;
  source: Source;
  source_time: string;
  video_id: string | null;
  query: string | null;
  post_id: string | null;
  title: string | null;
  channel: string | null;
  /** Watches: the video's channel (UC…). Subscriptions: the channel to subscribe to. */
  channel_id: string | null;
  dedupe_key: string | null;
  /** 'inferred': no date in the export; the planner sets source_time from its placement. */
  time_basis: 'exact' | 'inferred';
  /** A library save that runs inside this watch item (piggyback, PLAN §12.3). */
  host_id: number | null;
  import_skip: string | null;
  seq: number | null;
  status: EntryStatus;
  skip_reason: string | null;
  attempts: number;
  last_error: string | null;
  started_at: string | null;
  finished_at: string | null;
  evidence_json: string | null;
}

const MIGRATIONS: string[] = [
  `
  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    settings_json TEXT NOT NULL,
    profile TEXT NOT NULL,
    expected_identity TEXT,
    pause_reason TEXT
  );
  CREATE TABLE imports (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    filename TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    counts_json TEXT NOT NULL,
    UNIQUE (job_id, sha256)
  );
  CREATE TABLE entries (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    import_id INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    source TEXT NOT NULL,
    source_time TEXT NOT NULL,
    video_id TEXT, query TEXT, post_id TEXT, title TEXT, channel TEXT,
    dedupe_key TEXT,
    import_skip TEXT,            -- fixed at import (auto:ad, auto:removed, ...)
    seq INTEGER,
    status TEXT NOT NULL DEFAULT 'pending',
    skip_reason TEXT,            -- import_skip, a toggle/duplicate skip, or 'user' (sticky)
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    started_at TEXT, finished_at TEXT,
    evidence_json TEXT,
    -- Overlapping exports: the same item imported twice is stored once.
    UNIQUE (job_id, kind, source_time, dedupe_key, title)
  );
  CREATE INDEX entries_next ON entries (job_id, status, seq);
  CREATE INDEX entries_key ON entries (job_id, kind, dedupe_key);
  CREATE INDEX entries_finished ON entries (job_id, finished_at);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
    entry_id INTEGER,
    ts TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL
  );
  CREATE INDEX events_job ON events (job_id, id);
  `,
  // M2: the account the user confirmed on the dashboard (display only; the guard uses expected_identity).
  `ALTER TABLE jobs ADD COLUMN identity_json TEXT;`,
  // Spot checks (PLAN §6.4): videos finished after this were not yet seen in YouTube history.
  `ALTER TABLE jobs ADD COLUMN history_checked_at TEXT;`,
  // M3: server-wide settings (notifications), one JSON value per key.
  `CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);`,
  // M5: subscriptions and YouTube Music library (PLAN §12.2).
  `ALTER TABLE entries ADD COLUMN channel_id TEXT;
   ALTER TABLE entries ADD COLUMN time_basis TEXT NOT NULL DEFAULT 'exact';
   ALTER TABLE entries ADD COLUMN host_id INTEGER;
   CREATE INDEX entries_host ON entries (job_id, host_id);`,
];

export function openDb(path: string): Db {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  // FULL: an item marked done survives a power cut, not just a process kill.
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  const version = db.pragma('user_version', { simple: true }) as number;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
  return db;
}

const now = () => new Date().toISOString();

// ---- server-wide settings --------------------------------------------------

export function getAppSetting<T>(db: Db, key: string): T | null {
  const r = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(key) as { value_json: string } | undefined;
  return r ? (JSON.parse(r.value_json) as T) : null;
}

export function setAppSetting(db: Db, key: string, value: unknown): void {
  db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(
    key,
    JSON.stringify(value),
  );
}

// ---- jobs ----------------------------------------------------------------

type JobRow = Omit<Job, 'settings'> & { settings_json: string };
const toJob = (r: JobRow): Job => {
  const { settings_json, ...rest } = r;
  const raw = JSON.parse(settings_json) as Record<string, unknown>;
  // Before Music searches had their own switch, includeMusic covered them: keep that choice.
  if (raw.includeMusicSearches === undefined && raw.includeMusic !== undefined) raw.includeMusicSearches = raw.includeMusic;
  return { ...rest, settings: Settings.parse(raw) };
};

export function createJob(db: Db, name: string, profile: string): Job {
  const id = db
    .prepare('INSERT INTO jobs (name, created_at, settings_json, profile) VALUES (?, ?, ?, ?)')
    .run(name, now(), JSON.stringify(defaultSettings()), profile).lastInsertRowid;
  return getJob(db, Number(id))!;
}

export function getJob(db: Db, ref: number | string): Job | undefined {
  const r = (
    typeof ref === 'number' || /^\d+$/.test(ref)
      ? db.prepare('SELECT * FROM jobs WHERE id = ?').get(Number(ref))
      : db.prepare('SELECT * FROM jobs WHERE name = ?').get(ref)
  ) as JobRow | undefined;
  return r && toJob(r);
}

export function mustGetJob(db: Db, ref: number | string): Job {
  const j = getJob(db, ref);
  if (!j) throw new Error(`no job "${ref}" (see: rr job list)`);
  return j;
}

export function listJobs(db: Db): Job[] {
  return (db.prepare('SELECT * FROM jobs ORDER BY id').all() as JobRow[]).map(toJob);
}

export function updateJob(
  db: Db,
  id: number,
  patch: Partial<Pick<Job, 'name' | 'status' | 'settings' | 'expected_identity' | 'identity_json' | 'pause_reason' | 'history_checked_at'>>,
): void {
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'settings') {
      sets.push('settings_json = ?');
      vals.push(JSON.stringify(v));
    } else {
      sets.push(`${k} = ?`);
      vals.push(v);
    }
  }
  if (sets.length) db.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

export function deleteJob(db: Db, id: number): void {
  db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
}

// ---- imports --------------------------------------------------------------

export interface ImportResult {
  importId: number | null;
  duplicateFile: boolean;
  added: number;
  alreadyPresent: number;
}

export const sha256 = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

export function importItems(
  db: Db,
  jobId: number,
  file: { filename: string; sha256: string; kind: string },
  items: Item[],
  counts: Record<string, number>,
): ImportResult {
  const dup = db.prepare('SELECT id FROM imports WHERE job_id = ? AND sha256 = ?').get(jobId, file.sha256);
  if (dup) return { importId: null, duplicateFile: true, added: 0, alreadyPresent: items.length };

  return db.transaction(() => {
    const importId = Number(
      db
        .prepare('INSERT INTO imports (job_id, kind, filename, sha256, imported_at, counts_json) VALUES (?, ?, ?, ?, ?, ?)')
        .run(jobId, file.kind, file.filename, file.sha256, now(), JSON.stringify(counts)).lastInsertRowid,
    );
    const ins = db.prepare(`INSERT OR IGNORE INTO entries
      (job_id, import_id, kind, source, source_time, video_id, query, post_id, title, channel, channel_id, dedupe_key, time_basis, import_skip, status, skip_reason)
      VALUES (@job_id, @import_id, @kind, @source, @source_time, @video_id, @query, @post_id, @title, @channel, @channel_id, @dedupe_key, @time_basis, @import_skip, @status, @skip_reason)`);
    // Undated items get their time from the planner, so the unique index can't spot them
    // again in a later export: match those on (kind, key) instead.
    const known = db.prepare("SELECT 1 FROM entries WHERE job_id = ? AND kind = ? AND dedupe_key = ? AND time_basis = 'inferred'");
    let added = 0;
    for (const it of items) {
      if (it.timeBasis === 'inferred' && known.get(jobId, it.kind, it.dedupeKey ?? '')) continue;
      added += ins.run({
        job_id: jobId,
        import_id: importId,
        kind: it.kind,
        source: it.source,
        source_time: it.sourceTime,
        video_id: it.videoId,
        query: it.query,
        post_id: it.postId,
        title: it.title ?? '',
        channel: it.channel,
        channel_id: it.channelId ?? null,
        dedupe_key: it.dedupeKey ?? '',
        time_basis: it.timeBasis ?? 'exact',
        import_skip: it.importSkip,
        status: it.importSkip ? 'skipped' : 'pending',
        skip_reason: it.importSkip,
      }).changes;
    }
    return { importId, duplicateFile: false, added, alreadyPresent: items.length - added };
  })();
}

// ---- entries --------------------------------------------------------------

export function nextPending(db: Db, jobId: number): Entry | undefined {
  return db
    .prepare("SELECT * FROM entries WHERE job_id = ? AND status = 'pending' ORDER BY seq, id LIMIT 1")
    .get(jobId) as Entry | undefined;
}

export function markInProgress(db: Db, id: number): void {
  db.prepare("UPDATE entries SET status = 'in_progress', started_at = ?, attempts = attempts + 1 WHERE id = ?").run(now(), id);
}

export function finishEntry(
  db: Db,
  id: number,
  status: 'done' | 'skipped' | 'failed' | 'pending',
  info: { reason?: string | undefined; evidence?: unknown },
): void {
  db.prepare(
    `UPDATE entries SET status = @status, finished_at = @finished_at,
       skip_reason = CASE WHEN @status = 'skipped' THEN @reason ELSE skip_reason END,
       last_error = CASE WHEN @status IN ('failed', 'pending') THEN @reason ELSE NULL END,
       evidence_json = @evidence
     WHERE id = @id`,
  ).run({
    id,
    status,
    finished_at: status === 'pending' ? null : now(),
    reason: info.reason ?? null,
    evidence: info.evidence === undefined ? null : JSON.stringify(info.evidence),
  });
}

/** Crash recovery (PLAN §6.1): anything left in progress goes back to pending. */
export function requeueInProgress(db: Db, jobId: number): number {
  return db.prepare("UPDATE entries SET status = 'pending' WHERE job_id = ? AND status = 'in_progress'").run(jobId).changes;
}

export interface CheckedVideo {
  id: number;
  video_id: string;
  attempts: number;
  finished_at: string;
  seq: number | null;
  /** YouTube category recorded at replay time ("Music", …), if any. */
  category: string | null;
}

/** Done videos not yet confirmed by a spot check (finished at or after `sinceIso`, and before
 *  `untilIso` when given), newest first. */
export function unverifiedVideos(db: Db, jobId: number, sinceIso: string | null, limit = -1, untilIso: string | null = null): CheckedVideo[] {
  return db
    .prepare(
      `SELECT id, video_id, attempts, finished_at, seq, json_extract(evidence_json, '$.category') category FROM entries
       WHERE job_id = ? AND kind = 'watch' AND status = 'done' AND video_id IS NOT NULL
         -- Replayed on YouTube Music: listed in its own history, not on /feed/history.
         AND COALESCE(json_extract(evidence_json, '$.site'), 'www') <> 'music'
         -- Shorts: /feed/history lists only a few of them (behind its Shorts filter on some
         -- accounts), though My Activity has them all (2026-12-09).
         AND COALESCE(json_extract(evidence_json, '$.short'), 0) = 0
         AND (? IS NULL OR finished_at >= ?) AND (? IS NULL OR finished_at < ?)
       ORDER BY finished_at DESC, id DESC LIMIT ?`,
    )
    .all(jobId, sinceIso, sinceIso, untilIso, untilIso, limit) as CheckedVideo[];
}

/** Put done items back in the queue (they keep their place in the order). */
export function requeueEntries(db: Db, ids: number[], reason: string): number {
  if (!ids.length) return 0;
  const st = db.prepare("UPDATE entries SET status = 'pending', last_error = ? WHERE id = ? AND status = 'done'");
  let n = 0;
  db.transaction(() => {
    for (const id of ids) n += st.run(reason, id).changes;
  })();
  return n;
}

/** Items finished (done, skipped or failed by the engine) since `sinceIso`, for the caps. */
export function countReplayedSince(db: Db, jobId: number, sinceIso: string): number {
  const r = db
    .prepare("SELECT COUNT(*) n FROM entries WHERE job_id = ? AND finished_at >= ? AND status IN ('done', 'failed')")
    .get(jobId, sinceIso) as { n: number };
  return r.n;
}

export function oldestReplayedSince(db: Db, jobId: number, sinceIso: string): string | undefined {
  const r = db
    .prepare("SELECT MIN(finished_at) t FROM entries WHERE job_id = ? AND finished_at >= ? AND status IN ('done', 'failed')")
    .get(jobId, sinceIso) as { t: string | null };
  return r.t ?? undefined;
}

export function setUserSkip(db: Db, jobId: number, ids: number[], skip: boolean): number {
  const stmt = skip
    ? db.prepare(
        "UPDATE entries SET status = 'skipped', skip_reason = 'user' WHERE job_id = ? AND id = ? AND status IN ('pending', 'failed', 'skipped')",
      )
    : db.prepare(
        "UPDATE entries SET status = 'pending', skip_reason = NULL WHERE job_id = ? AND id = ? AND status = 'skipped' AND skip_reason = 'user'",
      );
  return db.transaction(() => ids.reduce((n, id) => n + stmt.run(jobId, id).changes, 0))();
}

export function retryEntries(db: Db, jobId: number, ids: number[] | 'failed'): number {
  if (ids === 'failed')
    return db
      .prepare("UPDATE entries SET status = 'pending', last_error = NULL WHERE job_id = ? AND status = 'failed'")
      .run(jobId).changes;
  const stmt = db.prepare(
    "UPDATE entries SET status = 'pending', last_error = NULL WHERE job_id = ? AND id = ? AND status IN ('failed', 'done')",
  );
  return db.transaction(() => ids.reduce((n, id) => n + stmt.run(jobId, id).changes, 0))();
}

// ---- events ---------------------------------------------------------------

export type Level = 'info' | 'warn' | 'error';

export interface EventRow {
  id: number;
  job_id: number | null;
  entry_id: number | null;
  ts: string;
  level: Level;
  message: string;
}

export function addEvent(db: Db, jobId: number | null, level: Level, message: string, entryId: number | null = null): EventRow {
  const ts = now();
  const id = Number(
    db.prepare('INSERT INTO events (job_id, entry_id, ts, level, message) VALUES (?, ?, ?, ?, ?)').run(jobId, entryId, ts, level, message)
      .lastInsertRowid,
  );
  return { id, job_id: jobId, entry_id: entryId, ts, level, message };
}

/** The newest `limit` events, oldest first; `beforeId` pages further back. */
export function recentEvents(db: Db, jobId: number, limit = 50, beforeId?: number): EventRow[] {
  return (
    db
      .prepare('SELECT * FROM events WHERE job_id = ? AND id < ? ORDER BY id DESC LIMIT ?')
      .all(jobId, beforeId ?? Number.MAX_SAFE_INTEGER, limit) as EventRow[]
  ).reverse();
}

// ---- entry queries (dashboard + CLI) --------------------------------------

export interface EntryFilter {
  status?: EntryStatus | undefined;
  kind?: string | undefined;
  source?: string | undefined;
  /** Text search over title, channel, query and video id. */
  q?: string | undefined;
}

function entryWhere(jobId: number, f: EntryFilter, skip: (keyof EntryFilter)[] = []) {
  const where = ['job_id = @job'];
  const params: Record<string, unknown> = { job: jobId };
  if (f.status && !skip.includes('status')) {
    where.push('status = @status');
    params.status = f.status;
  }
  if (f.kind && !skip.includes('kind')) {
    where.push('kind = @kind');
    params.kind = f.kind;
  }
  if (f.source && !skip.includes('source')) {
    where.push('source = @source');
    params.source = f.source;
  }
  if (f.q?.trim() && !skip.includes('q')) {
    where.push("(title LIKE @q ESCAPE '\\' OR channel LIKE @q ESCAPE '\\' OR query LIKE @q ESCAPE '\\' OR video_id = @qraw)");
    params.q = `%${f.q.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    params.qraw = f.q.trim();
  }
  return { sql: where.join(' AND '), params };
}

export function queryEntries(db: Db, jobId: number, f: EntryFilter, offset = 0, limit = 30) {
  const w = entryWhere(jobId, f);
  const rows = db
    .prepare(`SELECT * FROM entries WHERE ${w.sql} ORDER BY seq, id LIMIT @limit OFFSET @offset`)
    .all({ ...w.params, limit, offset }) as Entry[];
  const total = (db.prepare(`SELECT COUNT(*) n FROM entries WHERE ${w.sql}`).get(w.params) as { n: number }).n;
  // Counts per status for the filter chips: same filters except the status itself.
  const ws = entryWhere(jobId, f, ['status']);
  const byStatus: Record<string, number> = {};
  for (const r of db.prepare(`SELECT status, COUNT(*) n FROM entries WHERE ${ws.sql} GROUP BY status`).all(ws.params) as {
    status: string;
    n: number;
  }[])
    byStatus[r.status] = r.n;
  return { rows, total, byStatus };
}

export function getEntry(db: Db, jobId: number, id: number): Entry | undefined {
  return db.prepare('SELECT * FROM entries WHERE job_id = ? AND id = ?').get(jobId, id) as Entry | undefined;
}

export function currentEntry(db: Db, jobId: number): Entry | undefined {
  return db.prepare("SELECT * FROM entries WHERE job_id = ? AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1").get(jobId) as
    | Entry
    | undefined;
}

/** The next few pending items, in replay order. */
export function upcoming(db: Db, jobId: number, limit = 1): Entry[] {
  return db.prepare("SELECT * FROM entries WHERE job_id = ? AND status = 'pending' ORDER BY seq, id LIMIT ?").all(jobId, limit) as Entry[];
}

/** Items finished per hour for the last `hours` hours, oldest first (done + failed + skipped by the engine). */
export function hourlyCounts(db: Db, jobId: number, nowMs = Date.now(), hours = 24): number[] {
  const start = Math.floor(nowMs / 3_600_000) * 3_600_000 - (hours - 1) * 3_600_000;
  const out = new Array<number>(hours).fill(0);
  const rows = db
    .prepare(
      `SELECT finished_at FROM entries WHERE job_id = ? AND finished_at >= ? AND status IN ('done', 'failed', 'skipped')`,
    )
    .all(jobId, new Date(start).toISOString()) as { finished_at: string }[];
  for (const r of rows) {
    const i = Math.floor((Date.parse(r.finished_at) - start) / 3_600_000);
    if (i >= 0 && i < hours) out[i]!++;
  }
  return out;
}

export function deleteImport(db: Db, jobId: number, importId: number): { deleted: boolean; reason?: string } {
  const busy = db
    .prepare("SELECT COUNT(*) n FROM entries WHERE job_id = ? AND import_id = ? AND status IN ('done', 'in_progress', 'failed')")
    .get(jobId, importId) as { n: number };
  if (busy.n) return { deleted: false, reason: `${busy.n} item(s) from this file were already replayed` };
  const r = db.prepare('DELETE FROM imports WHERE job_id = ? AND id = ?').run(jobId, importId);
  return { deleted: r.changes > 0 };
}

export interface ImportRow {
  id: number;
  kind: string;
  filename: string;
  imported_at: string;
  counts: Record<string, number | string>;
}

export function listImports(db: Db, jobId: number): ImportRow[] {
  return (
    db.prepare('SELECT id, kind, filename, imported_at, counts_json FROM imports WHERE job_id = ? ORDER BY id').all(jobId) as {
      id: number;
      kind: string;
      filename: string;
      imported_at: string;
      counts_json: string;
    }[]
  ).map(({ counts_json, ...r }) => ({ ...r, counts: JSON.parse(counts_json) }));
}

// ---- stats ----------------------------------------------------------------

export interface JobStats {
  byStatus: Record<string, number>;
  byKindStatus: Record<string, Record<string, number>>;
  bySkipReason: Record<string, number>;
  firstTime: string | null;
  lastTime: string | null;
  /** source_time of the newest done item: how far the replay has reached. */
  reached: string | null;
}

export function jobStats(db: Db, jobId: number): JobStats {
  const byStatus: Record<string, number> = {};
  const byKindStatus: Record<string, Record<string, number>> = {};
  for (const r of db
    .prepare('SELECT kind, status, COUNT(*) n FROM entries WHERE job_id = ? GROUP BY kind, status')
    .all(jobId) as { kind: string; status: string; n: number }[]) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + r.n;
    (byKindStatus[r.kind] ??= {})[r.status] = r.n;
  }
  const bySkipReason: Record<string, number> = {};
  for (const r of db
    .prepare("SELECT skip_reason, COUNT(*) n FROM entries WHERE job_id = ? AND status = 'skipped' GROUP BY skip_reason")
    .all(jobId) as { skip_reason: string | null; n: number }[])
    bySkipReason[r.skip_reason ?? '(none)'] = r.n;
  const range = db
    .prepare('SELECT MIN(source_time) a, MAX(source_time) b FROM entries WHERE job_id = ?')
    .get(jobId) as { a: string | null; b: string | null };
  const reached = db
    .prepare("SELECT MAX(source_time) t FROM entries WHERE job_id = ? AND status = 'done'")
    .get(jobId) as { t: string | null };
  return { byStatus, byKindStatus, bySkipReason, firstTime: range.a, lastTime: range.b, reached: reached.t };
}

// ---- M5: actions ------------------------------------------------------------

/** Library saves that run inside watch `hostId` (piggyback), still to do. */
export function ridersOf(db: Db, jobId: number, hostId: number): Entry[] {
  return db
    .prepare("SELECT * FROM entries WHERE job_id = ? AND host_id = ? AND status = 'pending' ORDER BY seq, id")
    .all(jobId, hostId) as Entry[];
}

/** Items of one kind finished since `sinceIso` (done or failed), and the oldest of them: for the
 *  per-kind caps (subscriptions / library saves per hour). */
export function kindReplayedSince(db: Db, jobId: number, kind: string, sinceIso: string): { n: number; oldest: string | undefined } {
  const r = db
    .prepare(
      "SELECT COUNT(*) n, MIN(finished_at) t FROM entries WHERE job_id = ? AND kind = ? AND finished_at >= ? AND status IN ('done', 'failed')",
    )
    .get(jobId, kind, sinceIso) as { n: number; t: string | null };
  return { n: r.n, oldest: r.t ?? undefined };
}

/** How much dated history (watches, searches, posts; not import skips) each month holds, oldest
 *  first: the Import step's period slider draws it. Months in UTC, as 'YYYY-MM'. */
export function monthlyCounts(db: Db, jobId: number): { month: string; n: number }[] {
  return db
    .prepare(
      `SELECT substr(source_time, 1, 7) month, COUNT(*) n FROM entries
       WHERE job_id = ? AND kind IN ('watch', 'search', 'post') AND import_skip IS NULL
       GROUP BY month ORDER BY month`,
    )
    .all(jobId) as { month: string; n: number }[];
}
