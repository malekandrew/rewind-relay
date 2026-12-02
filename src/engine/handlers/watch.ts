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
  /** Seconds of real playback from the start before seeking. Without it the history bar stays
   *  at ~10% (2026-12-02 test: ~1 s → 10%; ~3–4 s → 100%). */
  introSec?: number;
  /** Seek to this many seconds before the end, then let it play out. */
  leadSec?: number;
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

/**
 * One look at the ad: if its skip button is visible, click it for real. Returns whether an
 * ad is (still) showing.
 */
async function adStep(b: BrowserDriver, log: Logger): Promise<boolean> {
  const ad = await b.evaluate<P.AdState>(P.AD_STATE);
  if (!ad.showing) return false;
  if (ad.skip) {
    await b.clickAt(ad.skip.x, ad.skip.y);
    await sleep(600);
    const after = await b.evaluate<P.AdState>(P.AD_STATE);
    log(after.showing && after.skip ? 'skip click did not take; will retry' : 'skipped the ad');
    return after.showing;
  }
  return true;
}

export async function replayWatch(
  b: BrowserDriver,
  videoId: string,
  log: Logger,
  opts: WatchOptions = {},
): Promise<HandlerResult> {
  const {
    adTimeoutMs = 120_000,
    endTimeoutMs = 60_000,
    settleMs = 5_000,
    liveMs = 15_000,
    introSec = 4,
    leadSec = 3,
  } = opts;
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

    // Not calling P.LOWEST_QUALITY: changing quality reloads the stream and cancels the
    // seek's play() (seen 2026-12-02). Revisit in M3 by setting it before the seek settles.
    const autoplayOff = await b.evaluate<boolean | null>(P.AUTOPLAY_OFF);
    // Autoplay would start (and log) the next video during the settle wait. Never run with it on.
    if (autoplayOff === false) return result('failed', 'could not switch autoplay off');
    log(autoplayOff === null ? 'autoplay switch not found (assuming off)' : 'autoplay off');

    // Ads: skip as soon as the button appears, otherwise sit through them. None with Premium.
    const adDeadline = Date.now() + adTimeoutMs;
    for (let seen = false; ; ) {
      const ad = await adStep(b, log);
      if (!ad) {
        if (seen) log('ad finished');
        break;
      }
      if (!seen) log('ad showing, waiting for the skip button');
      seen = true;
      if (Date.now() > adDeadline) return result('failed', 'ad did not finish in time');
      await sleep(400);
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

    // Like a person: let it really play a few seconds from the start first.
    const lead = Math.min(leadSec, Math.max(1, vs.duration! / 4));
    const intro = Math.min(introSec, Math.max(0, vs.duration! - lead - 1));
    if (intro > 0) {
      log(`playing the first ${intro}s`);
      await b.evaluate(`(async () => { const v = document.querySelector('#movie_player video'); try { await v.play(); } catch (e) {} })()`);
      await waitFor(
        `${intro}s of playback`,
        async () => {
          const s = await b.evaluate<P.VideoState>(P.VIDEO_STATE);
          return !s.adShowing && !s.paused && s.currentTime !== null && s.currentTime >= intro;
        },
        intro * 1000 + 30_000,
        200,
      );
    }

    log(`seek to ${(vs.duration! - lead).toFixed(1)} of ${vs.duration!.toFixed(1)}s and play it out`);
    const seek = await b.evaluate<string>(P.seekToEnd(lead));
    if (seek !== 'ok') log(`warning: ${seek}`);

    // The ad plays in the same <video>, so a stale `ended` can be left over from it.
    // Only accept the end once the seek has landed and playback reached the last moment.
    const dur = vs.duration!;
    await waitFor(
      'seek to land',
      async () => {
        const s = await b.evaluate<P.VideoState>(P.VIDEO_STATE);
        return !s.adShowing && s.currentTime !== null && s.currentTime >= dur - lead - 0.5;
      },
      15_000,
      200,
    );
    // Ads can show up here too: a mid-roll (skip or wait it out) or a post-roll right after
    // the video reached its end (seen 2026-12-02), which means the video itself has ended.
    let lastVideoTime = 0;
    let adSeen = false;
    const deadline = Date.now() + endTimeoutMs + adTimeoutMs;
    const end = await waitFor(
      'ended',
      async () => {
        const s = await b.evaluate<P.VideoState>(P.VIDEO_STATE);
        if (s.adShowing) {
          if (!adSeen) log(lastVideoTime >= dur - 1 ? 'post-roll ad after the end' : 'mid-roll ad, waiting / skipping');
          adSeen = true;
          if (lastVideoTime >= dur - 1) return { ...s, currentTime: lastVideoTime };
          await adStep(b, log);
          return null;
        }
        if (s.currentTime !== null) lastVideoTime = s.currentTime;
        const atEnd = s.currentTime !== null && s.currentTime >= dur - 0.3;
        return atEnd && (s.ended || s.playerState === 0) ? s : null;
      },
      deadline - Date.now(),
      300,
    );
    log(`ended at ${end.currentTime?.toFixed(1)} of ${dur.toFixed(1)}s; leaving it at the end for ${settleMs / 1000}s`);
    // Autoplay is off, so the player just sits at the end. Don't pause it.
    await sleep(settleMs);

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
