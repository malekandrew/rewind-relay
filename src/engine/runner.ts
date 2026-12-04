// Runner loop (PLAN §6.1): one item at a time, one commit per state change, resumable.
//
// Killing the process at any moment loses at most the item in progress; on the next start it
// goes back to pending and is replayed again (replaying one item twice is harmless).

import { connect, type BrowserDriver } from '../browser/driver.js';
import * as P from '../browser/page.js';
import type { Settings } from '../settings.js';
import {
  addEvent,
  countReplayedSince,
  finishEntry,
  kindReplayedSince,
  markInProgress,
  ridersOf,
  mustGetJob,
  nextPending,
  oldestReplayedSince,
  unverifiedVideos,
  requeueInProgress,
  updateJob,
  type Db,
  type Entry,
  type EventRow,
  type Level,
} from '../store/db.js';
import { replayLibraryAdd, saveToLibrary } from './handlers/library.js';
import { replayPost } from './handlers/post.js';
import { REFUSED, replaySubscribe } from './handlers/subscribe.js';
import { replaySearch } from './handlers/search.js';
import type { HandlerResult } from './handlers/types.js';
import { NOT_ON_MUSIC, replayWatch } from './handlers/watch.js';
import { applySpotCheck, HISTORY_SETTLE_MS, SHORT_BAR } from './spotcheck.js';
import { breakMs, capWaitMs, itemDelayMs, inQuietHours, msUntilQuietEnds } from './pacing.js';

const HOUR = 3_600_000;
const ITEM_TIMEOUT_MS = 5 * 60_000;

/** What the runner drives. The browser in production; a fake in tests. */
export interface ReplayTarget {
  identity(): Promise<P.Identity>;
  /** `skip` aborts when the user skips this item: stop driving the browser and return soon.
   *  `riders`: library saves to do inside this watch, after it (piggyback, PLAN §12.3); their
   *  results come back in `riders` of the result (any left out stay pending). */
  replay(e: Entry, s: Settings, log: (m: string) => void, skip?: AbortSignal, riders?: Entry[]): Promise<HandlerResult>;
  /** Reads /feed/history for spot checks. Optional: without it, spot checks are skipped. */
  history?(): Promise<P.HistoryPage>;
  close(): Promise<void>;
}

export const identityKey = (id: P.Identity) => `${id.datasyncId ?? '?'}|${id.delegatedSessionId ?? ''}`;

/** Handler failures that mean "stop and get a human", not "this item is bad". */
export function pauseReasonFor(reason: string | undefined): string | null {
  if (!reason) return null;
  if (reason.startsWith('blocked:')) return `Bot check or sign-in wall (${reason.slice(8).trim()})`;
  if (reason.includes('not signed in')) return 'Signed out of YouTube';
  if (reason.includes('autoplay')) return 'Could not switch autoplay off';
  if (reason.startsWith(REFUSED)) return `YouTube refused the action: ${reason.slice(REFUSED.length).trim()}. Lower the per-hour cap or wait, then resume`;
  return null;
}

export interface RunOptions {
  /** Stop after this many items in this run. */
  limit?: number;
  signal?: AbortSignal;
  log?: (m: string) => void;
  /** For tests: replaces real waiting. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => Date;
  /** How long YouTube gets to update a video's history bar before a spot check looks at it
   *  (default HISTORY_SETTLE_MS; tests use 0). */
  historySettleMs?: number;
  /** Live progress for the dashboard: log events, the item being replayed, its current step. */
  onUpdate?: (u: RunnerUpdate) => void;
  /** A fresh signal per item; aborting it skips that item ("Skip this one"). */
  itemSignal?: (entryId: number) => AbortSignal;
}

export const SKIPPED_BY_USER = 'skipped by user';

export type RunnerUpdate =
  | { type: 'event'; event: EventRow }
  | { type: 'item'; entryId: number }
  | { type: 'step'; entryId: number; message: string };

export interface RunSummary {
  processed: number;
  done: number;
  skipped: number;
  failed: number;
  requeuedOnStart: number;
  stop: 'completed' | 'paused' | 'stopped' | 'limit';
  reason?: string;
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, reject) => {
      t = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
    }),
  ]);
}

const describe = (e: Entry) =>
  e.kind === 'watch'
    ? `watch ${e.video_id}${e.title ? ` "${e.title.slice(0, 60)}"` : ''}`
    : e.kind === 'search'
      ? `search "${e.query}"`
      : e.kind === 'subscribe'
        ? `subscribe to ${e.channel_id}${e.title ? ` "${e.title.slice(0, 60)}"` : ''}`
        : e.kind === 'library_add'
          ? `save to library ${e.video_id}${e.title ? ` "${e.title.slice(0, 60)}"` : ''}`
          : `${e.kind} ${e.post_id ?? e.id}`;

/** The per-hour cap that applies to an item's kind (0 = none). */
const kindCap = (kind: string, s: Settings) =>
  kind === 'subscribe' ? s.subscribesPerHour : kind === 'library_add' ? s.librarySavesPerHour : 0;

export async function runJob(db: Db, jobRef: number | string, target: ReplayTarget, opts: RunOptions = {}): Promise<RunSummary> {
  const job = mustGetJob(db, jobRef);
  const sleep = opts.sleep ?? abortableSleep;
  const now = opts.now ?? (() => new Date());
  const signal = opts.signal;
  const settleMs = opts.historySettleMs ?? HISTORY_SETTLE_MS;
  const out = opts.log ?? (() => {});
  const ev = (level: Level, msg: string, entryId: number | null = null) => {
    const event = addEvent(db, job.id, level, msg, entryId);
    opts.onUpdate?.({ type: 'event', event });
    out(`${level === 'info' ? '' : level.toUpperCase() + ' '}${msg}`);
  };
  const pause = (reason: string): RunSummary['stop'] => {
    updateJob(db, job.id, { status: 'paused', pause_reason: reason });
    ev('warn', `paused: ${reason}`);
    return 'paused';
  };

  const summary: RunSummary = { processed: 0, done: 0, skipped: 0, failed: 0, requeuedOnStart: 0, stop: 'completed' };

  // Crash recovery.
  summary.requeuedOnStart = requeueInProgress(db, job.id);
  if (summary.requeuedOnStart) ev('warn', `resuming: ${summary.requeuedOnStart} interrupted item(s) back to pending`);

  updateJob(db, job.id, { status: 'running', pause_reason: null });
  ev('info', `run started (job "${job.name}")`);

  const guard = async (): Promise<string | null> => {
    const id = await target.identity();
    if (!id.loggedIn) return 'Signed out of YouTube';
    const key = identityKey(id);
    const expected = mustGetJob(db, job.id).expected_identity;
    if (!expected) {
      updateJob(db, job.id, { expected_identity: key });
      ev('info', `captured target identity ${key}`);
      return null;
    }
    if (expected !== key) return `Wrong account or channel: expected ${expected}, got ${key}`;
    return null;
  };

  /** History spot check (PLAN §6.4). Returns a pause reason, or null to carry on. */
  const spotCheck = async (s: Settings): Promise<string | null> => {
    if (!s.spotCheckEvery || !target.history) return null;
    let page: P.HistoryPage;
    try {
      page = await withTimeout(target.history(), 60_000, 'history page');
    } catch (err) {
      ev('warn', `spot check skipped: couldn't read YouTube history (${(err as Error).message})`);
      return null;
    }
    const r = applySpotCheck(db, mustGetJob(db, job.id), page, s, now().toISOString(), settleMs);
    ev(r.level, r.summary);
    return r.pause;
  };

  let consecutiveFailures = 0;
  /** The last history check before completing has run since the last replayed item. */
  let finalChecked = false;
  try {
    const g = (await guard()) ?? (await spotCheck(mustGetJob(db, job.id).settings));
    if (g) {
      summary.stop = pause(g);
      return summary;
    }

    for (;;) {
      if (signal?.aborted) {
        summary.stop = 'stopped';
        break;
      }
      if (opts.limit !== undefined && summary.processed >= opts.limit) {
        summary.stop = 'limit';
        break;
      }
      const s = mustGetJob(db, job.id).settings; // picks up settings changed mid-run

      // Waits: quiet hours, hourly and daily caps.
      const t = now();
      if (inQuietHours(s, t)) {
        const w = msUntilQuietEnds(s, t);
        ev('info', `quiet hours: waiting ${Math.round(w / 60_000)} min`);
        await sleep(w, signal);
        continue;
      }
      const hourAgo = new Date(t.getTime() - HOUR).toISOString();
      const dayAgo = new Date(t.getTime() - 24 * HOUR).toISOString();
      const capWait = Math.max(
        capWaitMs(countReplayedSince(db, job.id, hourAgo), s.hourlyCap, oldestReplayedSince(db, job.id, hourAgo), HOUR, t),
        capWaitMs(countReplayedSince(db, job.id, dayAgo), s.dailyCap, oldestReplayedSince(db, job.id, dayAgo), 24 * HOUR, t),
      );
      if (capWait) {
        ev('info', `hourly/daily cap reached: waiting ${Math.round(capWait / 60_000)} min`);
        await sleep(capWait, signal);
        continue;
      }

      const e = nextPending(db, job.id);
      if (!e && !finalChecked && s.spotCheckEvery && target.history) {
        // Before completing, check the videos the last regular check didn't cover, once YouTube
        // has had time to update their bars.
        finalChecked = true;
        const newest = unverifiedVideos(db, job.id, mustGetJob(db, job.id).history_checked_at, 1)[0];
        if (newest) {
          const wait = Date.parse(newest.finished_at) + settleMs - now().getTime();
          if (wait > 0) {
            ev('info', `last history check in ${Math.ceil(wait / 1000)}s`);
            await sleep(wait, signal);
            if (signal?.aborted) continue;
          }
          const g4 = await spotCheck(s);
          if (g4) {
            summary.stop = pause(g4);
            return summary;
          }
          if (nextPending(db, job.id)) continue; // re-queued videos: replay them first
        }
      }
      if (!e) {
        updateJob(db, job.id, { status: 'completed' });
        ev('info', 'all items replayed: job completed');
        summary.stop = 'completed';
        return summary;
      }

      // Per-kind caps (subscriptions, library saves per hour). The timeline is one sequence, so
      // the whole run waits; that keeps the order.
      const cap = kindCap(e.kind, s);
      if (cap) {
        const k = kindReplayedSince(db, job.id, e.kind, hourAgo);
        const w = capWaitMs(k.n, cap, k.oldest, HOUR, t);
        if (w) {
          ev('info', `${e.kind === 'subscribe' ? 'subscriptions' : 'library saves'} per hour cap reached: waiting ${Math.round(w / 60_000)} min`);
          await sleep(w, signal);
          continue;
        }
      }
      // Library saves that ride along with this watch (unless their cap is reached: then they
      // run on their own later, after the wait).
      let riders: Entry[] = [];
      if (e.kind === 'watch' && s.includeLibrary) {
        riders = ridersOf(db, job.id, e.id);
        if (riders.length && s.librarySavesPerHour) {
          const k = kindReplayedSince(db, job.id, 'library_add', hourAgo);
          riders = riders.slice(0, Math.max(0, s.librarySavesPerHour - k.n));
        }
      }

      markInProgress(db, e.id);
      for (const x of riders) markInProgress(db, x.id);
      opts.onUpdate?.({ type: 'item', entryId: e.id });
      ev('info', `#${e.seq} ${describe(e)} (from ${e.source_time.slice(0, 10)})${riders.length ? `, then save it to the library` : ''}`, e.id);
      const skip = opts.itemSignal?.(e.id);
      let r: HandlerResult;
      try {
        r = await withTimeout(target.replay(e, s, (m) => {
            out(`    ${m}`);
            opts.onUpdate?.({ type: 'step', entryId: e.id, message: m });
          }, skip, riders.length ? riders : undefined), ITEM_TIMEOUT_MS, 'item');
      } catch (err) {
        const msg = (err as Error).message;
        if (msg.startsWith('Chrome connection lost') && !skip?.aborted) {
          finishEntry(db, e.id, 'pending', { reason: msg });
          for (const x of riders) finishEntry(db, x.id, 'pending', {});
          ev('warn', `${msg}: item re-queued`, e.id);
          continue;
        }
        r = { status: 'failed', reason: msg, ms: 0 };
      }

      // Riders: record what the handler did for them; any it didn't get to go back to pending
      // and run on their own (standalone) when the queue reaches them.
      let riderPause: string | null = null;
      for (const x of riders) {
        const rr = r.riders?.find((y) => y.id === x.id)?.result;
        if (!rr) {
          finishEntry(db, x.id, 'pending', {});
          continue;
        }
        const rp = rr.status === 'failed' ? pauseReasonFor(rr.reason) : null;
        if (rp) {
          finishEntry(db, x.id, 'pending', { reason: rr.reason });
          riderPause ??= rp;
          continue;
        }
        finishEntry(db, x.id, rr.status, { reason: rr.reason, evidence: { ...(rr.evidence as object), piggyback: e.id } });
        summary[rr.status]++;
        ev(
          rr.status === 'failed' ? 'error' : 'info',
          `#${x.seq} ${describe(x)}: ${rr.status}${rr.reason ? `: ${rr.reason}` : ''} (${(rr.ms / 1000).toFixed(1)}s, inside #${e.seq})`,
          x.id,
        );
      }

      // The user skipped it: whatever the handler managed, it counts as skipped. skip_reason 'user'
      // is the same sticky skip as the Items page's Skip, so Unskip there puts it back.
      if (skip?.aborted) {
        finishEntry(db, e.id, 'skipped', { reason: 'user', evidence: r.evidence });
        summary.processed++;
        summary.skipped++;
        finalChecked = false;
        ev('info', `#${e.seq} skipped from the dashboard (${(r.ms / 1000).toFixed(1)}s)`, e.id);
        await sleep(itemDelayMs(s), signal);
        continue;
      }

      const pr = r.status === 'failed' ? pauseReasonFor(r.reason) : null;
      if (pr) {
        finishEntry(db, e.id, 'pending', { reason: r.reason });
        summary.stop = pause(pr);
        return summary;
      }

      finishEntry(db, e.id, r.status, { reason: r.reason, evidence: r.evidence });
      summary.processed++;
      finalChecked = false;
      summary[r.status]++;
      ev(
        r.status === 'failed' ? 'error' : 'info',
        `#${e.seq} ${r.status}${r.reason ? `: ${r.reason}` : ''} (${(r.ms / 1000).toFixed(1)}s)`,
        e.id,
      );
      if (riderPause) {
        summary.stop = pause(riderPause);
        return summary;
      }

      if (r.status === 'failed') {
        consecutiveFailures++;
        if (consecutiveFailures >= s.maxConsecutiveFailures) {
          summary.stop = pause(`${consecutiveFailures} failures in a row (last: ${r.reason})`);
          return summary;
        }
      } else consecutiveFailures = 0;

      if (summary.processed % s.guardEvery === 0) {
        const g2 = await guard();
        if (g2) {
          summary.stop = pause(g2);
          return summary;
        }
      }
      if (s.spotCheckEvery && summary.processed % s.spotCheckEvery === 0) {
        const g3 = await spotCheck(s);
        if (g3) {
          summary.stop = pause(g3);
          return summary;
        }
      }

      const brk = breakMs(s, summary.processed);
      if (brk) ev('info', `break: ${Math.round(brk / 1000)}s`);
      const acted = e.kind === 'subscribe' || e.kind === 'library_add' || riders.length > 0;
      await sleep((brk || itemDelayMs(s)) + (acted ? s.actionDelaySec * 1000 : 0), signal);
    }

    // Stopped by signal or limit: leave the job paused, resumable.
    updateJob(db, job.id, {
      status: 'paused',
      pause_reason: summary.stop === 'limit' ? `Stopped after ${opts.limit} item(s) (--limit)` : 'Stopped by user',
    });
    ev('info', `run ${summary.stop === 'limit' ? 'reached its limit' : 'stopped'}; resuming continues with the next item`);
    return summary;
  } catch (err) {
    summary.stop = pause(`Runner error: ${(err as Error).message}`);
    summary.reason = (err as Error).message;
    return summary;
  }
}

/** The driver as a handler sees it during one item: once `skip` aborts, every browser call
 *  throws, so the handler stops at its next step (its waits poll the page every 100–400 ms). */
function skippable(d: BrowserDriver, skip: AbortSignal): BrowserDriver {
  return new Proxy(d, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as unknown;
      if (typeof v !== 'function' || k === 'isConnected' || k === 'close' || k === 'onRequestDone') return v;
      return (...a: unknown[]) => {
        if (skip.aborted) return Promise.reject(new Error(SKIPPED_BY_USER));
        return (v as (...x: unknown[]) => unknown).apply(t, a);
      };
    },
  });
}

/** The real target: Chrome over the DevTools Protocol, reconnecting if Chrome restarts. */
export async function browserTarget(cdp: { host: string; port: number }, log: (m: string) => void): Promise<ReplayTarget> {
  let b: BrowserDriver | null = null;
  const driver = async (): Promise<BrowserDriver> => {
    if (b?.isConnected()) return b;
    for (let attempt = 1; ; attempt++) {
      try {
        b = await connect(cdp);
        if (attempt > 1) log(`reconnected to Chrome (attempt ${attempt})`);
        return b;
      } catch (e) {
        if (attempt >= 12) throw new Error(`Chrome not reachable: ${(e as Error).message}`);
        await abortableSleep(5_000);
      }
    }
  };
  return {
    async identity() {
      const d = await driver();
      await d.navigate('https://www.youtube.com/');
      const id = await d.evaluate<P.Identity>(P.IDENTITY);
      await d.navigate('about:blank').catch(() => undefined);
      return id;
    },
    async history() {
      const d = await driver();
      await d.navigate('https://www.youtube.com/feed/history');
      const page = await d.evaluate<P.HistoryPage>(P.HISTORY_PAGE);
      await d.navigate('about:blank').catch(() => undefined);
      return page;
    },
    async replay(e, s, itemLog, skip, riders) {
      const raw = await driver();
      const d = skip ? skippable(raw, skip) : raw;
      const onSkip = () => {
        itemLog('skipped by the user: leaving the page');
        void raw.navigate('about:blank', 10_000).catch(() => undefined);
      };
      skip?.addEventListener('abort', onSkip, { once: true });
      const res = await (async (): Promise<HandlerResult> => {
        switch (e.kind) {
          case 'watch': {
            const opts = {
              introSec: s.introSec,
              leadSec: s.leadSec,
              musicLeadSec: s.musicLeadSec,
              musicIntroSec: s.musicIntroSec,
              settleMs: s.settleSec * 1000,
              musicFull: s.musicVideos === 'full',
              playFull: s.musicVideos === 'full' && e.last_error === SHORT_BAR,
            };
            // YouTube Music items replay there, so they're recorded as YouTube Music activity
            // like the original (M3). Videos it won't play (non-music) fall back to YouTube.
            if (e.source === 'music' && s.musicSite === 'music') {
              const r = await replayWatch(d, e.video_id!, itemLog, { ...opts, site: 'music' });
              if (!(r.status === 'skipped' && r.reason === NOT_ON_MUSIC)) {
                // Piggyback: save the song from the YouTube Music page that's still open.
                if (riders?.length && r.status === 'done') {
                  const done: { id: number; result: HandlerResult }[] = [];
                  for (const x of riders) {
                    itemLog('saving it to the library');
                    done.push({ id: x.id, result: await saveToLibrary(d, itemLog) });
                  }
                  return { ...r, riders: done };
                }
                return r;
              }
              itemLog('YouTube Music won’t play it: replaying it on YouTube instead');
            }
            return replayWatch(d, e.video_id!, itemLog, opts);
          }
          case 'subscribe':
            return replaySubscribe(d, e.channel_id!, itemLog);
          case 'library_add':
            return replayLibraryAdd(d, e.video_id!, itemLog);
          case 'search':
            return replaySearch(d, e.query!, itemLog);
          case 'post':
            return replayPost(d, e.post_id!, itemLog);
          default:
            return { status: 'skipped', reason: `nothing to replay for kind ${e.kind}`, ms: 0 };
        }
      })().finally(() => skip?.removeEventListener('abort', onSkip));
      // A dropped connection is Chrome's fault, not the item's: retry it after reconnecting.
      if (res.status === 'failed' && !raw.isConnected()) throw new Error(`Chrome connection lost (${res.reason})`);
      return res;
    },
    async close() {
      await b?.close();
    },
  };
}
