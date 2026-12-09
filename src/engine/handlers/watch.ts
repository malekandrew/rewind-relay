// Watch handler: the recipe proven by hand in console tests 1–2 (PLAN §6.2).

import type { BrowserDriver, NetRecord } from '../../browser/driver.js';
import * as P from '../../browser/page.js';
import { collectWatchEvidence, finalAtEnd, watchRegistered, watchUrl } from '../evidence.js';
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
  /** Real mouse moves over the player while it plays (default on). */
  activity?: boolean;
  /** How to leave the page: 'logo' clicks YouTube's logo (in-app navigation), 'blank' loads about:blank. */
  exit?: 'logo' | 'blank';
  /** Seek to this many seconds before the end, then let it play out. */
  leadSec?: number;
  /** Music-category videos: play them all the way through (their bar only fills that way)
   *  instead of the quick recipe (history entry, short bar). */
  musicFull?: boolean;
  /** Play this video all the way through whatever its category (a retry after its history bar
   *  came out short). */
  playFull?: boolean;
  /** 'music' replays on music.youtube.com (recorded as YouTube Music activity). */
  site?: 'www' | 'music';
  /** The seek's lead on YouTube Music (default 6 s). */
  musicLeadSec?: number;
  /** Seconds of listening on YouTube Music before the seek (default 30 s). */
  musicIntroSec?: number;
}

const STALL_MS = 2_500;
/** At the real end with no progress for this long counts as ended: some players sit there
 *  buffering instead of firing `ended` (2026-12-09). */
const AT_END_STILL_MS = 1_000;
/** After a reload, seek this far before the end: an earlier seek plays through where the
 *  usual one stalls for good (2026-12-09: a seek to −3 s stalled every time, −12 s played out). */
const RELOAD_LEAD_SEC = 15;

/** The seek to the end stalled for good: worth one more try on a fresh page. */
class Stalled extends Error {}

/** Reason when YouTube Music won't play a video (non-music videos are "unavailable" there): the
 *  caller replays it on www.youtube.com instead. */
export const NOT_ON_MUSIC = 'not playable on YouTube Music';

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

/**
 * Keep the page "in use" like a viewer would: small real mouse moves over the player every
 * 1-3 s. YouTube reports the time since the last user activity (`lact`) with every playback
 * ping; idle sessions got a 10% history bar instead of a full one (2026-12-02 tests).
 */
function startActivity(b: BrowserDriver): () => void {
  let on = true;
  (async () => {
    let x = 0;
    let y = 0;
    while (on) {
      try {
        const r = await b.evaluate<{ x: number; y: number; w: number; h: number } | null>(P.PLAYER_RECT);
        if (r) {
          // Wander inside the middle of the player, away from its controls.
          const tx = r.x + r.w * (0.25 + Math.random() * 0.5);
          const ty = r.y + r.h * (0.2 + Math.random() * 0.4);
          if (!x) [x, y] = [tx, ty];
          for (let i = 1; i <= 4 && on; i++) {
            await b.mouseMove(Math.round(x + ((tx - x) * i) / 4), Math.round(y + ((ty - y) * i) / 4));
            await sleep(30 + Math.random() * 40);
          }
          [x, y] = [tx, ty];
        }
      } catch {
        /* page navigating; try again shortly */
      }
      await sleep(1000 + Math.random() * 2000);
    }
  })();
  return () => {
    on = false;
  };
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
    settleMs = 1_000,
    liveMs = 15_000,
    introSec = 4,
    leadSec = 3,
    activity = true,
    exit = 'logo',
    musicFull = false,
    playFull = false,
    site = 'www',
  } = opts;
  const onMusic = site === 'music';
  let category: string | null = null;
  /** Opened as a Short (on /shorts/). */
  let isShort = false;
  // YouTube Music can play the same song under another ID (its audio-only "song" version instead
  // of the music video, or the other way round), and reports it under that ID (M3 acceptance run).
  let playedId = videoId;
  /** Evidence for the video that really played. On YouTube Music, if nothing was reported for
   *  the expected ID but exactly one other ID was, that's the one it played. */
  const evidence = () => {
    const ev = collectWatchEvidence(playedId, records);
    if (onMusic && !ev.playback.length && !ev.watchtime.length && ev.otherDocids.length === 1) {
      playedId = ev.otherDocids[0]!;
      return collectWatchEvidence(playedId, records);
    }
    return ev;
  };
  const t0 = Date.now();
  const records: NetRecord[] = [];
  const off = b.onRequestDone((r) => records.push(r));
  let stopActivity = () => {};
  const result = (status: HandlerResult['status'], reason?: string, extra: object = {}): HandlerResult => ({
    status,
    ...(reason ? { reason } : {}),
    evidence: { ...evidence(), site, ...(playedId !== videoId && { playedAs: playedId }), ...(category && { category }), ...(isShort && { short: true }), ...extra },
    ms: Date.now() - t0,
  });

  try {
    for (let attempt = 1; ; attempt++) {
      try {
        log(`open ${watchUrl(videoId, site)}`);
        await b.navigate(watchUrl(videoId, site));
        if (activity) stopActivity = startActivity(b);

        const challenge = await b.evaluate<string | null>(P.CHALLENGE);
        if (challenge) return result('failed', `blocked: ${challenge}`);

        const id = await b.evaluate<P.Identity>(P.IDENTITY);
        if (!id.loggedIn && !allowSignedOut()) return result('failed', 'not signed in to YouTube');

        await waitFor('player', () => b.evaluate<boolean>(P.PLAYER_READY), 20_000);
        const play = await b.evaluate<P.Playability>(P.PLAYABILITY);
        category = play.category;
        // YouTube sends Shorts to /shorts/<id> (2026-12-09), whose player loops instead of ending.
        const short = !onMusic && (await b.evaluate<boolean>(`location.pathname.startsWith('/shorts/')`));
        isShort = short;
        if (short) log('opened as a Short (it loops: pausing it at its end)');
        if (onMusic && play.videoId && play.videoId !== videoId) {
          playedId = play.videoId;
          log(`YouTube Music plays it as ${playedId}`);
        }
        log(`playability ${play.status}${play.reason ? ` (${play.reason})` : ''}, length ${play.lengthSeconds}s${category ? `, category ${category}` : ''}`);
        if (play.status !== 'OK') {
          if (onMusic && play.status === 'UNPLAYABLE') return result('skipped', NOT_ON_MUSIC);
          return result('skipped', unplayableReason(play.status, play.reason));
        }

        // Not calling P.LOWEST_QUALITY: changing quality reloads the stream and cancels the
        // seek's play() (seen 2026-12-02). Revisit in M3 by setting it before the seek settles.
        const autoplayOff = await b.evaluate<boolean | null>(onMusic ? P.AUTOMIX_OFF : P.AUTOPLAY_OFF);
        // Autoplay would start (and log) the next video during the settle wait. Never run with it on.
        if (autoplayOff === false) return result('failed', 'could not switch autoplay off');
        if (autoplayOff === null && onMusic) return result('failed', 'YouTube Music autoplay switch not found');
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
          // No end to seek to, so no final report: a playback report YouTube accepted is the proof
          // (spot checks found both live streams tested in history, M3).
          const pb = evidence().playback.some((h) => h.ok);
          return pb ? result('done', 'live stream: opened briefly, no seek') : result('failed', `live stream: no accepted playback ping for ${videoId}`);
        }

        // Like a person: let it really play a few seconds from the start first. Music videos keep
        // no resume point, so in "play in full" mode they play (nearly) all the way through.
        const baseLead = attempt > 1 ? Math.max(leadSec, RELOAD_LEAD_SEC) : leadSec;
        let lead = Math.min(onMusic ? Math.max(baseLead, opts.musicLeadSec ?? 6) : baseLead, Math.max(1, vs.duration! / 4));
        // YouTube Music shows no red bars, so playing songs in full buys nothing there.
        const full = !onMusic && (playFull || (musicFull && category === 'Music'));
        if (full)
          log(playFull ? 'its history bar came out short last time: playing it in full' : 'music video: playing it in full (its history bar only fills that way)');
        const intro = Math.min(full ? Infinity : onMusic ? (opts.musicIntroSec ?? 30) : introSec, Math.max(0, vs.duration! - lead - 1));
        if (intro > 0) {
          log(`playing the first ${intro}s`);
          await b.evaluate(`(async () => { const v = ${P.ACTIVE_VIDEO}; try { await v.play(); } catch (e) {} })()`);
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
        if (short) await b.evaluate(P.PAUSE_AT_END);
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
        ).catch(() => {
          throw new Stalled('the seek never landed');
        });
        // Ads can show up here too: a mid-roll (skip or wait it out) or a post-roll right after
        // the video reached its end (seen 2026-12-02), which means the video itself has ended.
        let lastVideoTime = 0;
        let adSeen = false;
        // A seek can stall in buffering for good (seen on YouTube Music: the end of some streams
        // never loads). No progress for a few seconds → seek again, a bit earlier.
        let movedAt = Date.now();
        let reseeks = 0;
        const deadline = Date.now() + endTimeoutMs + adTimeoutMs;
        const end = await waitFor(
          'ended',
          async () => {
            const s = await b.evaluate<P.VideoState>(P.VIDEO_STATE);
            // The player gave up on the stream and reloaded it (length unknown, back at 0).
            if (!s.adShowing && lastVideoTime > 5 && !short && (s.duration === null || (s.currentTime !== null && s.currentTime < 0.5)))
              throw new Stalled(`the player reset itself at ${lastVideoTime.toFixed(1)}s`);
            if (!s.adShowing && !s.ended && s.currentTime !== null) {
              if (Math.abs(s.currentTime - lastVideoTime) > 0.05) movedAt = Date.now();
              else if (Date.now() - movedAt > STALL_MS && s.currentTime < (s.duration ?? dur) - 0.3) {
                if (reseeks >= 2) throw new Stalled(`stuck at ${s.currentTime.toFixed(1)}s`);
                reseeks++;
                lead = Math.min(lead + 5, Math.max(1, dur - 1));
                log(`stuck at ${s.currentTime.toFixed(1)}s: seeking again to ${(dur - lead).toFixed(1)}s`);
                await b.evaluate<string>(P.seekToEnd(lead));
                movedAt = Date.now();
              }
            }
            if (s.adShowing) {
              if (!adSeen) log(lastVideoTime >= dur - 1 ? 'post-roll ad after the end' : 'mid-roll ad, waiting / skipping');
              adSeen = true;
              if (lastVideoTime >= dur - 1) return { ...s, currentTime: lastVideoTime };
              await adStep(b, log);
              return null;
            }
            // A Short loops: it never fires `ended`. PAUSE_AT_END stops it at its last moment; if it
            // still wrapped to the start, having just played its last moment counts as the end.
            if (short && s.paused && s.currentTime !== null && s.currentTime >= (s.duration ?? dur) - 0.5) return { ...s, ended: true };
            if (short && s.currentTime !== null && lastVideoTime >= dur - lead - 0.5 && s.currentTime < lastVideoTime - 1
              && lastVideoTime >= (s.duration ?? dur) - 1.5)
              return { ...s, currentTime: lastVideoTime, ended: true };
            if (s.currentTime !== null) lastVideoTime = s.currentTime;
            // The length can shrink once the stream is loaded (YouTube Music: 238.0 → 237.561 s), so
            // compare with the player's current duration, not the one read before the seek.
            const len = s.duration !== null && s.duration > 0 ? s.duration : dur;
            const atEnd = s.currentTime !== null && s.currentTime >= len - 0.3;
            return atEnd && (s.ended || s.playerState === 0 || Date.now() - movedAt > AT_END_STILL_MS) ? s : null;
          },
          deadline - Date.now(),
          300,
        );
        // Mouse activity only while it plays: stop as soon as it has ended.
        stopActivity();
        log(`ended at ${end.currentTime?.toFixed(1)} of ${dur.toFixed(1)}s; at the end for ${settleMs / 1000}s`);
        // Autoplay is off, so the player just sits at the end. Don't pause it. (A Short is paused.)
        await sleep(settleMs);

        // Leave the way a viewer would: through YouTube's own navigation (logo → home), which makes
        // the player send its last report (`final=1`). Wait for exactly that report, not a fixed
        // time. The next item navigates straight from the home page (no about:blank detour).
        const gotFinal = () => finalAtEnd(evidence(), dur);
        const tLeave = Date.now();
        // YouTube Music keeps its player running across its own pages, so its logo doesn't end the
        // session; stopping the player does (and sends final=1 at once).
        const logo = !onMusic && exit === 'logo' ? await b.evaluate<{ x: number; y: number } | null>(P.LOGO_POS) : null;
        if (onMusic) await b.evaluate(P.STOP_VIDEO);
        else if (logo) await b.clickAt(logo.x, logo.y);
        else await b.navigate('about:blank', 10_000).catch(() => undefined);
        await waitFor('final report', async () => gotFinal(), 6_000, 100).catch(() => undefined);
        const how = onMusic ? 'stopping the player' : logo ? 'the YouTube logo' : 'about:blank';
        log(`left via ${how}; final report ${gotFinal() ? `after ${((Date.now() - tLeave) / 1000).toFixed(1)}s` : 'NOT seen'}`);

        const ev = evidence();
        const verdict = watchRegistered(ev, dur);
        log(`evidence: ${ev.playback.filter((h) => h.ok).length} playback, ${ev.watchtime.filter((h) => h.ok).length} watchtime ping(s) accepted`);
        return result(verdict.ok ? 'done' : 'failed', verdict.why);
      } catch (e) {
        if (!(e instanceof Stalled) || attempt > 1) throw e;
        stopActivity();
        log(`${e.message}: reloading the page and seeking further back`);
      }
    }
  } catch (e) {
    return result('failed', (e as Error).message);
  } finally {
    stopActivity();
    off();
  }
}
