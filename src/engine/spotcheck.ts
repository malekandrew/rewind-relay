// History spot checks (PLAN §6.4): open /feed/history and confirm that recently replayed videos
// are really there, with a full red bar. The per-item check (YouTube's own reporting requests)
// can't see what YouTube finally shows; this can.
//
// Verdicts:
// - history paused → pause the job; every video since the last good check goes back in the queue.
// - most of the sample missing (≥ half and ≥ 3) → the same: something systemic (signed out, wrong
//   account, YouTube not recording).
// - a few missing or with a short bar → those go back in the queue once; a second miss fails the
//   item ("not in YouTube history"), a second short bar only logs a warning.
// - otherwise → passed: the job remembers the time, and the next check starts from there.

import type { HistoryPage } from '../browser/page.js';
import type { Settings } from '../settings.js';
import { finishEntry, requeueEntries, unverifiedVideos, updateJob, type Db, type Job } from '../store/db.js';

export interface SpotCheckResult {
  /** Set when the job must pause. */
  pause: string | null;
  /** One line for the activity log. */
  summary: string;
  level: 'info' | 'warn';
  checked: number;
  requeued: number;
  failed: number;
}

/** YouTube needs a moment to update a video's bar in history (seen: 10% two seconds after the
 *  replay, 100% later), so videos finished more recently than this wait for the next check. */
export const HISTORY_SETTLE_MS = 60_000;

/** Reason stored on a video re-queued for a short bar: its retry plays it in full when the job
 *  is set to play songs in full (the runner reads it). */
export const SHORT_BAR = 'history bar not full';

export function applySpotCheck(
  db: Db,
  job: Job,
  page: HistoryPage,
  s: Settings,
  nowIso: string,
  settleMs = HISTORY_SETTLE_MS,
): SpotCheckResult {
  const since = job.history_checked_at;
  const cutoff = new Date(Date.parse(nowIso) - settleMs).toISOString();
  const sample = unverifiedVideos(db, job.id, since, s.spotCheckSize, cutoff);
  const res: SpotCheckResult = { pause: null, summary: '', level: 'info', checked: sample.length, requeued: 0, failed: 0 };
  const requeueAll = (why: string) => {
    const all = unverifiedVideos(db, job.id, since).map((v) => v.id);
    res.requeued = requeueEntries(db, all, why);
  };

  if (page.state === 'off') {
    requeueAll('watch history was paused');
    res.pause = 'Watch history is paused on this account';
    res.summary = `spot check: watch history is paused; ${res.requeued} video(s) since the last check back in the queue`;
    res.level = 'warn';
    return res;
  }

  if (!sample.length) {
    res.summary = `spot check: watch history is ${page.state ?? 'not readable (check it by hand)'}; nothing new to look for`;
    res.level = page.state ? 'info' : 'warn';
    return res;
  }

  const onPage = new Map(page.items.map((i) => [i.videoId, i.pct]));
  const missing = sample.filter((v) => !onPage.has(v.video_id));
  const shortBar = (v: (typeof sample)[number]) => onPage.has(v.video_id) && (onPage.get(v.video_id) ?? 100) < s.fullBarPct;
  // Music videos replayed the quick way are expected to show a short bar: not a problem.
  const expectedShort = (v: (typeof sample)[number]) => v.category === 'Music' && s.musicVideos === 'quick';
  const musicShort = sample.filter((v) => shortBar(v) && expectedShort(v));
  const short = sample.filter((v) => shortBar(v) && !expectedShort(v));

  if (missing.length >= Math.max(3, Math.ceil(sample.length / 2))) {
    requeueAll('not found in YouTube history');
    res.pause = `${missing.length} of ${sample.length} recent videos aren’t in YouTube history (signed out, another account, or history not recording?)`;
    res.summary = `spot check failed: ${missing.length}/${sample.length} missing from history; ${res.requeued} video(s) back in the queue`;
    res.level = 'warn';
    return res;
  }

  const retry: number[] = [];
  for (const v of missing) {
    if (v.attempts < 2) retry.push(v.id);
    else {
      finishEntry(db, v.id, 'failed', { reason: 'not in YouTube history after a replay and a retry' });
      res.failed++;
    }
  }
  const shortRetry = short.filter((v) => v.attempts < 2).map((v) => v.id);
  res.requeued = requeueEntries(db, retry, 'not found in YouTube history') + requeueEntries(db, shortRetry, SHORT_BAR);

  const ok = sample.length - missing.length - short.length - musicShort.length;
  const parts = [`${ok}/${sample.length} in history with a full bar`];
  if (musicShort.length) parts.push(`${musicShort.length} music video(s) with the expected short bar`);
  if (missing.length) parts.push(`${missing.length} missing`);
  if (short.length)
    parts.push(`${short.length} with a short bar (${short.map((v) => `${v.video_id} ${Math.round(onPage.get(v.video_id) ?? 0)}%`).join(', ')})`);
  if (res.requeued) parts.push(`${res.requeued} back in the queue`);
  if (res.failed) parts.push(`${res.failed} failed`);
  res.summary = `spot check: ${parts.join('; ')}`;
  res.level = missing.length || short.length ? 'warn' : 'info';
  // Everything up to the cutoff has been looked at (and the misses are queued again), so the
  // next check starts from there; newer videos are checked next time.
  updateJob(db, job.id, { history_checked_at: cutoff });
  return res;
}
