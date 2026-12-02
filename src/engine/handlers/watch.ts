// Watch handler: the recipe proven by hand in console tests 1–2 (PLAN §6.2).

import type { BrowserDriver, NetRecord } from '../../browser/driver.js';
import * as P from '../../browser/page.js';
import { collectWatchEvidence, watchRegistered, watchUrl } from '../evidence.js';
import { allowSignedOut, sleep, waitFor, type Logger } from '../util.js';
import type { HandlerResult } from './types.js';

export interface WatchOptions {
  /** Max time to sit through ads that can't be skipped. */
  adTimeoutMs?: number;
  /** Max time from the seek to the `ended` event. */
  endTimeoutMs?: number;
  /** Extra wait after `ended`, so the final pings go out (README: "plus a few seconds"). */
  settleMs?: number;
  /** How long to keep a live stream open before calling it done. */
  liveMs?: number;
}

/** Map a non-OK playabilityStatus to a skip reason (PLAN §6.2 step 2). */
export function unplayableReason(status: string | null, reason: string | null): string {
  const r = (reason ?? '').toLowerCase();
  if (status === 'ERROR') return 'removed';
  if (status === 'LOGIN_REQUIRED') return r.includes('age') ? 'age-restricted' : 'private';
  if (status === 'LIVE_STREAM_OFFLINE') return 'upcoming';
  if (r.includes('member')) return 'members-only';
  if (r.includes('country') || r.includes('region')) return 'region-blocked';
  if (r.includes('private')) return 'private';
  return `unplayable (${status ?? 'unknown'}${reason ? `: ${reason}` : ''})`;
}

export async function replayWatch(
  b: BrowserDriver,
  videoId: string,
  log: Logger,
  opts: WatchOptions = {},
): Promise<HandlerResult> {
  const { adTimeoutMs = 120_000, endTimeoutMs = 60_000, settleMs = 3_000, liveMs = 15_000 } = opts;
  const t0 = Date.now();
  const records: NetRecord[] = [];
  const off = b.onRequestDone((r) => records.push(r));
  const result = (status: HandlerResult['status'], reason?: string, extra: object = {}): HandlerResult => ({
    status,
    ...(reason ? { reason } : {}),
    evidence: { ...collectWatchEvidence(videoId, records), ...extra },
    ms: Date.now() - t0,
  });

  try {
    log(`open ${watchUrl(videoId)}`);
    await b.navigate(watchUrl(videoId));

    const challenge = await b.evaluate<string | null>(P.CHALLENGE);
    if (challenge) return result('failed', `blocked: ${challenge}`);

    const id = await b.evaluate<P.Identity>(P.IDENTITY);
    if (!id.loggedIn && !allowSignedOut()) return result('failed', 'not signed in to YouTube');

    await waitFor('player', () => b.evaluate<boolean>(P.PLAYER_READY), 20_000);
    const play = await b.evaluate<P.Playability>(P.PLAYABILITY);
    log(`playability ${play.status}${play.reason ? ` (${play.reason})` : ''}, length ${play.lengthSeconds}s`);
    if (play.status !== 'OK') return result('skipped', unplayableReason(play.status, play.reason));

    await b.evaluate(P.LOWEST_QUALITY);

    // Ads: skip when possible, otherwise sit through them. Never happens with Premium.
    const adDeadline = Date.now() + adTimeoutMs;
    for (let seen = false; ; ) {
      const ad = await b.evaluate<P.AdState>(P.AD_STEP);
      if (!ad.showing) {
        if (seen) log('ad finished');
        break;
      }
      if (!seen) log('ad showing, waiting / skipping');
      seen = true;
      if (ad.skipped) log('clicked skip');
      if (Date.now() > adDeadline) return result('failed', 'ad did not finish in time');
      await sleep(500);
    }

    const vs = await waitFor(
      'video duration',
      async () => {
        const s = await b.evaluate<P.VideoState>(P.VIDEO_STATE);
        return s.present && s.duration !== null && !s.adShowing ? s : null;
      },
      20_000,
    );

    if (play.isLive || vs.duration === -1) {
      log(`live stream: keeping it open ${liveMs / 1000}s`);
      await sleep(liveMs);
      await b.evaluate(P.STOP_PLAYER);
      return result('done', 'live stream: opened briefly, no seek');
    }

    log(`seek to ${(vs.duration! - 1).toFixed(1)} of ${vs.duration!.toFixed(1)}s and play`);
    const seek = await b.evaluate<string>(P.SEEK_TO_END);
    if (seek !== 'ok') log(`warning: ${seek}`);

    await waitFor(
      'ended',
      async () => {
        const s = await b.evaluate<P.VideoState>(P.VIDEO_STATE);
        return s.ended || s.playerState === 0;
      },
      endTimeoutMs,
      300,
    );
    log(`ended; settling ${settleMs / 1000}s`);
    await sleep(settleMs);
    await b.evaluate(P.STOP_PLAYER);

    // Leaving the page flushes any last pings, and stops autoplay for good.
    await b.navigate('about:blank', 10_000).catch(() => undefined);
    await sleep(1_000);

    const ev = collectWatchEvidence(videoId, records);
    const verdict = watchRegistered(ev);
    log(`evidence: ${ev.playback.filter((h) => h.ok).length} playback, ${ev.watchtime.filter((h) => h.ok).length} watchtime ping(s) accepted`);
    return result(verdict.ok ? 'done' : 'failed', verdict.why);
  } catch (e) {
    return result('failed', (e as Error).message);
  } finally {
    off();
  }
}
