// The watch handler against a fake YouTube player (no browser): the YouTube Music path, a length
// that shrinks after the seek, a seek that stalls, and the fallback for non-music videos.

import { describe, expect, it } from 'vitest';
import type { BrowserDriver, NetRecord } from '../src/browser/driver.js';
import * as P from '../src/browser/page.js';
import { NOT_ON_MUSIC, replayWatch } from '../src/engine/handlers/watch.js';

interface FakeOpts {
  /** Length the player reports before the stream loads, and the real one after the seek. */
  len: number;
  realLen?: number;
  status?: string;
  /** The first seek never loads (buffering for good). */
  stallFirstSeek?: boolean;
  /** YouTube accepts nothing (no reporting requests at all). */
  noPings?: boolean;
  /** YouTube Music plays (and reports) another ID for the song; `inResponse` = its player
   *  response says so too. */
  swapTo?: { id: string; inResponse: boolean };
}

/** A player whose clock runs 20× real time. Sends YouTube's reporting requests like the real one. */
function fakePlayer(o: FakeOpts) {
  const SPEED = 20;
  const calls: string[] = [];
  const listeners: ((r: NetRecord) => void)[] = [];
  let host = 'www';
  let t = 0;
  let dur = o.len;
  let playing = false;
  let ended = false;
  let stalled = false;
  let seeks = 0;
  let last = Date.now();
  let id = '';
  const tick = () => {
    const now = Date.now();
    if (playing && !stalled && !ended) t += ((now - last) / 1000) * SPEED;
    last = now;
    if (t >= dur) {
      t = dur;
      ended = true;
      playing = false;
    }
  };
  const ping = (path: string, q: Record<string, string | number>) => {
    if (o.noPings) return;
    const url = `https://${host}.youtube.com${path}?${new URLSearchParams({ docid: id, ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])) })}`;
    const r: NetRecord = { requestId: String(Math.random()), url, method: 'GET', resourceType: 'Ping', status: 204, finished: true, errorText: undefined };
    for (const l of listeners) l(r);
  };
  const d: BrowserDriver = {
    async navigate(url) {
      calls.push(`navigate ${url}`);
      const u = new URL(url);
      if (u.hostname.endsWith('youtube.com') && u.pathname === '/watch') {
        host = u.hostname.split('.')[0]!;
        id = u.searchParams.get('v')!;
        if (o.swapTo) id = o.swapTo.id;
        t = 0;
        dur = o.len;
        ended = false;
        playing = (o.status ?? 'OK') === 'OK';
        last = Date.now();
        if (playing) ping('/api/stats/playback', { cmt: 0, len: dur });
      }
    },
    async evaluate<T>(expr: string): Promise<T> {
      tick();
      const r = (v: unknown) => v as T;
      if (expr === P.CHALLENGE) return r(null);
      if (expr === P.IDENTITY) return r({ loggedIn: true, datasyncId: 'a', delegatedSessionId: null, sessionIndex: 0, avatarAlt: null });
      if (expr === P.PLAYER_READY) return r(true);
      if (expr === P.PLAYABILITY)
        return r({ videoId: o.swapTo && !o.swapTo.inResponse ? new URL(calls[0]!.slice(9)).searchParams.get('v') : id, status: o.status ?? 'OK', reason: o.status === 'UNPLAYABLE' ? 'Video unavailable' : null, isLive: false, lengthSeconds: Math.round(o.len), category: 'Music' });
      if (expr === P.AUTOPLAY_OFF || expr === P.AUTOMIX_OFF) {
        calls.push(expr === P.AUTOMIX_OFF ? 'automix off' : 'autoplay off');
        return r(true);
      }
      if (expr === P.AD_STATE) return r({ showing: false, skip: null });
      if (expr === P.PLAYER_RECT) return r({ x: 0, y: 0, w: 640, h: 360 });
      if (expr === P.VIDEO_STATE)
        return r({ present: true, duration: dur, currentTime: t, paused: !playing, ended, playerState: ended ? 0 : stalled ? 3 : 1, adShowing: false });
      if (expr.includes('v.currentTime = Math.max(0, v.duration -')) {
        const lead = Number(/v\.duration - ([\d.]+)/.exec(expr)![1]);
        seeks++;
        calls.push(`seek -${lead}`);
        if (o.realLen) dur = o.realLen; // the stream loads: the exact length
        t = Math.max(0, dur - lead);
        playing = true;
        stalled = !!o.stallFirstSeek && seeks === 1;
        ping('/api/stats/watchtime', { cmt: t, len: dur, state: 'playing' });
        return r('ok');
      }
      if (expr.includes('v.play()')) return r(undefined); // the intro's play()
      if (expr === P.STOP_VIDEO) {
        calls.push('stopVideo');
        ping('/api/stats/watchtime', { cmt: dur, len: dur, final: 1, state: 'paused' });
        return r(true);
      }
      if (expr === P.LOGO_POS) return r({ x: 10, y: 10 });
      return r(null);
    },
    async screenshot() {
      return Buffer.alloc(0);
    },
    async clickAt(x, y) {
      calls.push(`click ${x},${y}`);
      if (x === 10 && y === 10) ping('/api/stats/watchtime', { cmt: dur, len: dur, final: 1, state: 'paused' }); // the logo
    },
    async mouseMove() {},
    onRequestDone(cb) {
      listeners.push(cb);
      return () => listeners.splice(listeners.indexOf(cb), 1);
    },
    isConnected: () => true,
    async close() {},
  };
  return { d, calls };
}

const fast = { introSec: 0.1, settleMs: 0, activity: false };

describe('watch handler (fake player)', () => {
  it('YouTube Music: listens, seeks, plays out, stops the player for the final report', async () => {
    const { d, calls } = fakePlayer({ len: 200 });
    const r = await replayWatch(d, 'song0000001', () => {}, { ...fast, site: 'music', musicIntroSec: 20, musicLeadSec: 6 });
    expect(r).toMatchObject({ status: 'done', evidence: { site: 'music', category: 'Music' } });
    expect(calls[0]).toBe('navigate https://music.youtube.com/watch?v=song0000001');
    expect(calls).toContain('automix off');
    expect(calls).toContain('seek -6');
    expect(calls).toContain('stopVideo');
    expect(calls.some((c) => c.startsWith('click'))).toBe(false); // no logo on YouTube Music
  });

  it('a length that shrinks once the stream loads still counts as the end (238.0 → 237.561)', async () => {
    const { d } = fakePlayer({ len: 238, realLen: 237.561 });
    const r = await replayWatch(d, 'song0000002', () => {}, { ...fast, site: 'music', musicIntroSec: 1, endTimeoutMs: 5_000, adTimeoutMs: 0 });
    expect(r.status).toBe('done');
  });

  it('a seek that stalls is tried again, a bit earlier', async () => {
    const { d, calls } = fakePlayer({ len: 120, stallFirstSeek: true });
    const log: string[] = [];
    const r = await replayWatch(d, 'song0000003', (m) => log.push(m), { ...fast, site: 'music', musicIntroSec: 1, musicLeadSec: 6, endTimeoutMs: 10_000, adTimeoutMs: 0 });
    expect(r.status).toBe('done');
    expect(calls.filter((c) => c.startsWith('seek'))).toEqual(['seek -6', 'seek -11']);
    expect(log.some((m) => /stuck at .*seeking again/.test(m))).toBe(true);
  }, 15_000);

  it('YouTube Music playing the song under another ID still counts (and records both)', async () => {
    for (const inResponse of [true, false]) {
      const { d } = fakePlayer({ len: 120, swapTo: { id: 'audioVer001', inResponse } });
      const log: string[] = [];
      const r = await replayWatch(d, 'videoVer001', (m) => log.push(m), { ...fast, site: 'music', musicIntroSec: 1 });
      expect(r).toMatchObject({ status: 'done', evidence: { videoId: 'audioVer001', playedAs: 'audioVer001' } });
      if (inResponse) expect(log).toContain('YouTube Music plays it as audioVer001');
    }
    // On YouTube, another ID's reports are never taken for this one.
    const { d } = fakePlayer({ len: 120, swapTo: { id: 'otherVid001', inResponse: false } });
    expect((await replayWatch(d, 'thisVid0001', () => {}, { ...fast })).status).toBe('failed');
  }, 30_000);

  it('a video YouTube Music won’t play is handed back for YouTube', async () => {
    const { d } = fakePlayer({ len: 300, status: 'UNPLAYABLE' });
    const r = await replayWatch(d, 'vid00000004', () => {}, { ...fast, site: 'music' });
    expect(r).toMatchObject({ status: 'skipped', reason: NOT_ON_MUSIC });
  });

  it('a live stream is opened briefly; done only with an accepted playback report', async () => {
    const live = fakePlayer({ len: -1 });
    expect(await replayWatch(live.d, 'live0000001', () => {}, { ...fast, liveMs: 10 })).toMatchObject({ status: 'done', reason: 'live stream: opened briefly, no seek' });
    const silent = fakePlayer({ len: -1, noPings: true });
    expect((await replayWatch(silent.d, 'live0000002', () => {}, { ...fast, liveMs: 10 })).status).toBe('failed');
  });

  it('YouTube: the usual recipe, leaving via the logo', async () => {
    const { d, calls } = fakePlayer({ len: 100 });
    const r = await replayWatch(d, 'vid00000005', () => {}, { ...fast, leadSec: 3 });
    expect(r).toMatchObject({ status: 'done', evidence: { site: 'www' } });
    expect(calls).toContain('autoplay off');
    expect(calls).toContain('click 10,10');
    expect(calls).not.toContain('stopVideo');
  });
});
