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
>;

export interface PlanChange {
  id: number;
  status: EntryStatus;
  skip_reason: string | null;
  seq: number;
}

const KIND_ORDER: Record<string, number> = { watch: 0, post: 1, search: 2, other: 3 };

function recalculable(e: PlanInput): boolean {
  if (e.import_skip) return false;
  if (e.status === 'pending') return true;
  return e.status === 'skipped' && e.skip_reason !== 'user' && (e.skip_reason ?? '').startsWith('auto:');
}

/** Returns only the entries whose status, skip_reason or seq changes. */
export function plan(entries: PlanInput[], s: Settings): PlanChange[] {
  const target = new Map<number, { status: EntryStatus; skip_reason: string | null }>();

  // 1. Toggles.
  const toggleSkip = (e: PlanInput): string | null => {
    const off = typeOf(e) && !s[TYPE_SETTING[typeOf(e)!]];
    return off ? `auto:toggle_${typeOf(e)}` : null;
  };

  // 2. Unique mode: among items that would replay (or already did), keep the newest per key.
  const newest = new Map<string, PlanInput>();
  const candidate = (e: PlanInput) =>
    !e.import_skip && !(e.status === 'skipped' && e.skip_reason === 'user') && toggleSkip(e) === null;
  const isUnique = (kind: string) =>
    (kind === 'watch' && s.videos === 'unique') || (kind === 'search' && s.searches === 'unique') || kind === 'post';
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

  // 3. Order: every entry gets a seq, so the entries list reads in replay order.
  const sorted = [...entries].sort((a, b) => {
    if (s.order === 'separate') {
      const k = (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9);
      if (k) return k;
    }
    return a.source_time < b.source_time ? -1 : a.source_time > b.source_time ? 1 : a.id - b.id;
  });

  const changes: PlanChange[] = [];
  sorted.forEach((e, i) => {
    const seq = i + 1;
    const t = target.get(e.id) ?? { status: e.status, skip_reason: e.skip_reason };
    if (t.status !== e.status || t.skip_reason !== e.skip_reason || seq !== e.seq) {
      changes.push({ id: e.id, status: t.status, skip_reason: t.skip_reason, seq });
    }
  });
  return changes;
}

/** The replay types the user can turn on and off (Rules → What to replay). */
export const REPLAY_TYPES = ['videos', 'music', 'searches', 'music_searches', 'posts'] as const;
export type ReplayType = (typeof REPLAY_TYPES)[number];
export const TYPE_SETTING = {
  videos: 'includeVideos',
  music: 'includeMusic',
  searches: 'includeSearches',
  music_searches: 'includeMusicSearches',
  posts: 'includePosts',
} as const satisfies Record<ReplayType, keyof Settings>;

export function typeOf(e: { kind: string; source: string }): ReplayType | null {
  if (e.kind === 'post') return 'posts';
  if (e.kind === 'watch') return e.source === 'music' ? 'music' : 'videos';
  if (e.kind === 'search') return e.source === 'music' ? 'music_searches' : 'searches';
  return null;
}

/** Re-plan a job in one transaction. Returns how many entries changed. A completed job with
 *  something new to replay (a type turned on, a new import, a retry) becomes ready again. */
export function applyPlan(db: Db, jobId: number, s: Settings): number {
  const rows = db
    .prepare(
      `SELECT id, kind, source, source_time, NULLIF(dedupe_key, '') dedupe_key, import_skip, status, skip_reason, seq
       FROM entries WHERE job_id = ?`,
    )
    .all(jobId) as PlanInput[];
  const changes = plan(rows, s);
  const upd = db.prepare('UPDATE entries SET status = @status, skip_reason = @skip_reason, seq = @seq WHERE id = @id');
  db.transaction(() => {
    for (const c of changes) upd.run(c);
    db.prepare(
      `UPDATE jobs SET status = 'ready' WHERE id = ? AND status = 'completed'
         AND EXISTS (SELECT 1 FROM entries WHERE job_id = jobs.id AND status = 'pending')`,
    ).run(jobId);
  })();
  return changes.length;
}
