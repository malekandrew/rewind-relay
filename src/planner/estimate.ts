// Rough duration estimate for the preview (PLAN §5 step 4) and the run view.

import type { Settings } from '../settings.js';

const TYPICAL_SONG_SEC = 210;

/** Seconds one item takes in the browser, without ads. Measured in M0. */
export function secondsPerItem(kind: string, s: Settings): number {
  // YouTube Music items ('watch_music'): load, listen, seek lead, stop (M3: ~40 s with 30 s + 6 s).
  if (kind === 'watch_music' && s.musicSite === 'music') return 4 + s.musicIntroSec + s.musicLeadSec;
  // Songs played in full on YouTube: a typical song's length (songs from regular YouTube history
  // can't be told apart before they play, so those count as normal videos).
  if (kind === 'watch_music' && s.musicVideos === 'full') return 4 + TYPICAL_SONG_SEC;
  // Subscribe: open the channel, click, reload to confirm. Library save: ~2 s inside the song's
  // own replay ('library_ride'), ~6 s on its own (open the song without playing it, save).
  if (kind === 'subscribe') return 5;
  if (kind === 'library_ride') return 2;
  if (kind === 'library_add') return 6;
  if (kind === 'watch' || kind === 'watch_music') return 3 + s.introSec + s.leadSec + s.settleSec + 1; // load, play, outro, settle, leave via logo
  return 5; // search / post: load + checks
}

export function estimateSeconds(pending: Record<string, number>, s: Settings): number {
  // Piggybacked saves aren't items of their own for delays, breaks and caps.
  const items = Object.entries(pending).reduce((a, [k, n]) => a + (k === 'library_ride' ? 0 : n), 0);
  if (!items && !pending.library_ride) return 0;
  let work = 0;
  for (const [kind, n] of Object.entries(pending)) work += n * secondsPerItem(kind, s);
  const actions = (pending.subscribe ?? 0) + (pending.library_add ?? 0) + (pending.library_ride ?? 0);
  const delays = items * ((s.delayMinSec + s.delayMaxSec) / 2) + actions * s.actionDelaySec;
  const breaks = s.breakEvery ? Math.floor(items / s.breakEvery) * ((s.breakMinSec + s.breakMaxSec) / 2) : 0;
  let total = work + delays + breaks;
  // Caps put a floor under it.
  if (s.hourlyCap > 0) total = Math.max(total, (items / s.hourlyCap) * 3600);
  if (s.subscribesPerHour > 0) total = Math.max(total, ((pending.subscribe ?? 0) / s.subscribesPerHour) * 3600);
  const saves = (pending.library_add ?? 0) + (pending.library_ride ?? 0);
  if (s.librarySavesPerHour > 0) total = Math.max(total, (saves / s.librarySavesPerHour) * 3600);
  const days = s.dailyCap > 0 ? items / s.dailyCap : 0;
  if (days > 1) total = Math.max(total, Math.floor(days) * 86_400);
  // Quiet hours stretch the wall-clock time.
  if (s.quietHours) {
    const [a, b] = s.quietHours;
    const quiet = (b - a + 24) % 24;
    if (quiet > 0) total *= 24 / (24 - quiet);
  }
  return Math.round(total);
}

export function formatDuration(sec: number): string {
  if (sec < 90) return `${Math.round(sec)}s`;
  const m = Math.round(sec / 60);
  if (m < 90) return `${m} min`;
  const h = sec / 3600;
  if (h < 48) return `${h.toFixed(1)} h`;
  return `${(h / 24).toFixed(1)} days`;
}
