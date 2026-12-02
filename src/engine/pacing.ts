// Pacing (PLAN §6.6): random delays, hourly/daily caps, quiet hours, breaks. Pure functions.

import type { Settings } from '../settings.js';

export const randomBetween = (min: number, max: number, rnd = Math.random) => min + (max - min) * rnd();

/** Pause between two items, in ms. */
export function itemDelayMs(s: Settings, rnd = Math.random): number {
  const lo = Math.min(s.delayMinSec, s.delayMaxSec);
  const hi = Math.max(s.delayMinSec, s.delayMaxSec);
  return Math.round(randomBetween(lo, hi, rnd) * 1000);
}

/** A longer break after every `breakEvery` items replayed in this run, or 0. */
export function breakMs(s: Settings, replayedThisRun: number, rnd = Math.random): number {
  if (!s.breakEvery || replayedThisRun === 0 || replayedThisRun % s.breakEvery !== 0) return 0;
  return Math.round(randomBetween(s.breakMinSec, s.breakMaxSec, rnd) * 1000);
}

/** Inside quiet hours? [start, end) in local time; wraps midnight when start > end. */
export function inQuietHours(s: Settings, d: Date): boolean {
  if (!s.quietHours) return false;
  const [a, b] = s.quietHours;
  const h = d.getHours();
  if (a === b) return false;
  return a < b ? h >= a && h < b : h >= a || h < b;
}

/** ms until quiet hours end (0 if not in them). */
export function msUntilQuietEnds(s: Settings, d: Date): number {
  if (!inQuietHours(s, d)) return 0;
  const end = new Date(d);
  end.setHours(s.quietHours![1], 0, 0, 0);
  if (end <= d) end.setDate(end.getDate() + 1);
  return end.getTime() - d.getTime();
}

/**
 * How long to wait for a rolling cap: if `count` items were replayed in the last `windowMs`
 * and that's at the cap, wait until the oldest of them leaves the window.
 */
export function capWaitMs(count: number, cap: number, oldestIso: string | undefined, windowMs: number, now: Date): number {
  if (cap <= 0 || count < cap || !oldestIso) return 0; // 0 = no cap
  return Math.max(1_000, Date.parse(oldestIso) + windowMs - now.getTime());
}
