// Planner (PLAN §5 step 3): applies the toggles, decides pending vs skipped, assigns replay order.
//
// Rules:
// - Import skips (auto:ad, auto:removed, ...) never change.
// - `done`, `in_progress` and `failed` items keep their status (failed waits for a retry).
// - `user` skips are sticky: re-planning never overrides them.
// - Everything else (pending, or skipped by a toggle/duplicate rule) is recalculated.
// - Unique mode keeps the NEWEST item of each key and marks older ones auto:duplicate.
// - seq: oldest first. `merged` = one timeline; `separate` = watches, then posts, then searches.

import type { Db, Entry, EntryStatus } from '../store/db.js';
import type { Settings } from '../settings.js';

export type PlanInput = Pick<
  Entry,
  'id' | 'kind' | 'source' | 'source_time' | 'dedupe_key' | 'import_skip' | 'status' | 'skip_reason' | 'seq'
> &
  Partial<Pick<Entry, 'video_id' | 'channel' | 'channel_id' | 'time_basis' | 'host_id'>>;

export interface PlanChange {
  id: number;
  status: EntryStatus;
  skip_reason: string | null;
  seq: number;
  source_time: string;
  host_id: number | null;
}

// Subscriptions and library saves sit with the watches they follow.
const KIND_ORDER: Record<string, number> = { watch: 0, subscribe: 0, library_add: 0, post: 1, search: 2, other: 3 };
const DATED: ReadonlySet<string> = new Set(['watch', 'search', 'post']);
const REPLAYS: ReadonlySet<EntryStatus> = new Set(['pending', 'in_progress', 'done', 'failed']);

function recalculable(e: PlanInput): boolean {
  if (e.import_skip) return false;
  if (e.status === 'pending') return true;
  return e.status === 'skipped' && e.skip_reason !== 'user' && (e.skip_reason ?? '').startsWith('auto:');
}

/** Returns only the entries whose status, skip_reason or seq changes. */
export function plan(entries: PlanInput[], s: Settings): PlanChange[] {
  const target = new Map<number, { status: EntryStatus; skip_reason: string | null }>();

  // 1. Toggles.
  const from = s.rangeFrom ? `${s.rangeFrom}T00:00:00.000Z` : null;
  const until = s.rangeUntil ? `${s.rangeUntil}T00:00:00.000Z` : null;
  const toggleSkip = (e: PlanInput): string | null => {
    const off = typeOf(e) && !s[TYPE_SETTING[typeOf(e)!]];
    if (off) return `auto:toggle_${typeOf(e)}`;
    // The chosen period applies to dated history only (subscriptions and library saves are
    // placed among the watches instead).
    if (DATED.has(e.kind) && ((from && e.source_time < from) || (until && e.source_time >= until))) return 'auto:out_of_range';
    return null;
  };

  // 2. Unique mode: among items that would replay (or already did), keep the newest per key.
  const newest = new Map<string, PlanInput>();
  const candidate = (e: PlanInput) =>
    !e.import_skip && !(e.status === 'skipped' && e.skip_reason === 'user') && toggleSkip(e) === null;
  const isUnique = (kind: string) =>
    (kind === 'watch' && s.videos === 'unique') ||
    (kind === 'search' && s.searches === 'unique') ||
    kind === 'post' ||
    kind === 'subscribe' ||
    kind === 'library_add';
  for (const e of entries) {
    if (!candidate(e) || !e.dedupe_key || !isUnique(e.kind)) continue;
    const k = `${e.kind}\u0000${e.dedupe_key}`;
    const cur = newest.get(k);
    if (!cur || e.source_time > cur.source_time || (e.source_time === cur.source_time && e.id > cur.id)) newest.set(k, e);
  }

  for (const e of entries) {
    if (!recalculable(e)) continue;
    const t = toggleSkip(e);
    if (t) {
      target.set(e.id, { status: 'skipped', skip_reason: t });
      continue;
    }
    if (e.dedupe_key && isUnique(e.kind) && newest.get(`${e.kind}\u0000${e.dedupe_key}`)?.id !== e.id) {
      target.set(e.id, { status: 'skipped', skip_reason: 'auto:duplicate' });
      continue;
    }
    target.set(e.id, { status: 'pending', skip_reason: null });
  }

  const statusOf = (e: PlanInput) => target.get(e.id)?.status ?? e.status;

  // 3. Undated actions (subscriptions, library saves) get a time from their placement (§12.3).
  const place = placeActions(entries, s, statusOf, (e) => recalculable(e));

  // 4. Order: every entry gets a seq, so the entries list reads in replay order.
  const timeOf = (e: PlanInput) => place.get(e.id)?.time ?? e.source_time;
  const sorted = [...entries].sort((a, b) => {
    if (s.order === 'separate') {
      const k = (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9);
      if (k) return k;
    }
    const ta = timeOf(a);
    const tb = timeOf(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    // An action placed after a watch shares its time: the watch goes first.
    const ia = a.time_basis === 'inferred' ? 1 : 0;
    const ib = b.time_basis === 'inferred' ? 1 : 0;
    return ia - ib || a.id - b.id;
  });

  const changes: PlanChange[] = [];
  sorted.forEach((e, i) => {
    const seq = i + 1;
    const t = target.get(e.id) ?? { status: e.status, skip_reason: e.skip_reason };
    const p = place.get(e.id);
    const source_time = p?.time ?? e.source_time;
    const host_id = p ? p.host : (e.host_id ?? null);
    if (
      t.status !== e.status ||
      t.skip_reason !== e.skip_reason ||
      seq !== e.seq ||
      source_time !== e.source_time ||
      host_id !== (e.host_id ?? null)
    ) {
      changes.push({ id: e.id, status: t.status, skip_reason: t.skip_reason, seq, source_time, host_id });
    }
  });
  return changes;
}

/**
 * Where each undated action goes (PLAN §12.3), for the ones not yet replayed:
 * - subscribe: right after the replayed watch of that channel's Nth video
 *   (`subscribeAfterWatches`; fewer watches → after the last one); never watched → at the start.
 * - library_add: right after the song's replayed watch; never played → at the start. When that
 *   watch replays on YouTube Music and hasn't run yet, the save runs inside it (`host`).
 * "At the start" is just before the oldest dated item.
 */
function placeActions(
  entries: PlanInput[],
  s: Settings,
  statusOf: (e: PlanInput) => EntryStatus,
  movable: (e: PlanInput) => boolean,
): Map<number, { time: string; host: number | null }> {
  const out = new Map<number, { time: string; host: number | null }>();
  const actions = entries.filter((e) => e.time_basis === 'inferred' && movable(e));
  if (!actions.length) return out;

  const dated = entries.filter((e) => e.time_basis !== 'inferred');
  const first = dated.reduce<string | null>((m, e) => (m === null || e.source_time < m ? e.source_time : m), null);
  const start = first ? new Date(Date.parse(first) - 1000).toISOString() : actions[0]!.source_time;

  const watches = dated
    .filter((e) => e.kind === 'watch' && REPLAYS.has(statusOf(e)))
    .sort((a, b) => (a.source_time < b.source_time ? -1 : a.source_time > b.source_time ? 1 : a.id - b.id));
  const byChannelId = new Map<string, PlanInput[]>();
  const byChannelName = new Map<string, PlanInput[]>();
  const byVideo = new Map<string, PlanInput[]>();
  const push = (m: Map<string, PlanInput[]>, k: string | null | undefined, e: PlanInput) => {
    if (!k) return;
    const l = m.get(k);
    if (l) l.push(e);
    else m.set(k, [e]);
  };
  for (const w of watches) {
    push(byChannelId, w.channel_id, w);
    // Imports from before channel IDs were stored only have the name.
    push(byChannelName, w.channel?.trim().toLowerCase(), w);
    push(byVideo, w.video_id, w);
  }

  for (const a of actions) {
    if (s.actionsAtStart) {
      out.set(a.id, { time: start, host: null });
      continue;
    }
    if (a.kind === 'subscribe') {
      const list = byChannelId.get(a.channel_id ?? '') ?? byChannelName.get(a.channel?.trim().toLowerCase() ?? '');
      const host = list?.[Math.min(s.subscribeAfterWatches, list.length) - 1];
      out.set(a.id, { time: host?.source_time ?? start, host: null });
    } else if (a.kind === 'library_add') {
      const list = byVideo.get(a.video_id ?? '') ?? [];
      const host = list.find((w) => w.source === 'music') ?? list[0];
      const piggyback =
        !!host &&
        host.source === 'music' &&
        s.musicSite === 'music' &&
        statusOf(host) === 'pending' &&
        statusOf(a) === 'pending';
      out.set(a.id, { time: host?.source_time ?? start, host: piggyback ? host.id : null });
    }
  }
  return out;
}

/** The replay types the user can turn on and off (Rules → What to replay). */
export const REPLAY_TYPES = ['videos', 'music', 'searches', 'music_searches', 'posts', 'subscriptions', 'library'] as const;
export type ReplayType = (typeof REPLAY_TYPES)[number];
export const TYPE_SETTING = {
  videos: 'includeVideos',
  music: 'includeMusic',
  searches: 'includeSearches',
  music_searches: 'includeMusicSearches',
  posts: 'includePosts',
  subscriptions: 'includeSubscriptions',
  library: 'includeLibrary',
} as const satisfies Record<ReplayType, keyof Settings>;

export function typeOf(e: { kind: string; source: string }): ReplayType | null {
  if (e.kind === 'post') return 'posts';
  if (e.kind === 'subscribe') return 'subscriptions';
  if (e.kind === 'library_add') return 'library';
  if (e.kind === 'watch') return e.source === 'music' ? 'music' : 'videos';
  if (e.kind === 'search') return e.source === 'music' ? 'music_searches' : 'searches';
  return null;
}

/** Re-plan a job in one transaction. Returns how many entries changed. A completed job with
 *  something new to replay (a type turned on, a new import, a retry) becomes ready again. */
export function applyPlan(db: Db, jobId: number, s: Settings): number {
  const rows = db
    .prepare(
      `SELECT id, kind, source, source_time, NULLIF(dedupe_key, '') dedupe_key, import_skip, status, skip_reason, seq,
         video_id, channel, channel_id, time_basis, host_id
       FROM entries WHERE job_id = ?`,
    )
    .all(jobId) as PlanInput[];
  const changes = plan(rows, s);
  const upd = db.prepare(
    'UPDATE entries SET status = @status, skip_reason = @skip_reason, seq = @seq, source_time = @source_time, host_id = @host_id WHERE id = @id',
  );
  db.transaction(() => {
    for (const c of changes) upd.run(c);
    db.prepare(
      `UPDATE jobs SET status = 'ready' WHERE id = ? AND status = 'completed'
         AND EXISTS (SELECT 1 FROM entries WHERE job_id = jobs.id AND status = 'pending')`,
    ).run(jobId);
  })();
  return changes.length;
}
