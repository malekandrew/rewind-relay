import { describe, expect, it } from 'vitest';
import type { NetRecord } from '../src/browser/driver.js';
import {
  classifyStats,
  collectWatchEvidence,
  findSearchLoad,
  parseVideoId,
  searchUrl,
  watchRegistered,
  finalAtEnd,
} from '../src/engine/evidence.js';
import { unplayableReason } from '../src/engine/handlers/watch.js';

let n = 0;
const rec = (url: string, status: number | undefined = 204, extra: Partial<NetRecord> = {}): NetRecord => ({
  requestId: String(++n),
  url,
  method: 'GET',
  resourceType: 'Ping',
  status,
  finished: status !== undefined,
  errorText: undefined,
  ...extra,
});

const VID = 'aaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbb';
const pb = (id: string, s?: number) => rec(`https://www.youtube.com/api/stats/playback?ns=yt&docid=${id}&cpn=x`, s);
const wt = (id: string, s?: number) => rec(`https://www.youtube.com/api/stats/watchtime?ns=yt&docid=${id}&st=0&et=1`, s);
const fin = (id: string, cmt = 100, s?: number) =>
  rec(`https://www.youtube.com/api/stats/watchtime?ns=yt&docid=${id}&st=${cmt}&et=${cmt}&cmt=${cmt}&len=100&state=paused&final=1`, s);

describe('classifyStats', () => {
  it('recognises playback and watchtime pings', () => {
    expect(classifyStats(pb(VID))).toMatchObject({ kind: 'playback', docid: VID, ok: true });
    expect(classifyStats(wt(VID))).toMatchObject({ kind: 'watchtime', docid: VID, ok: true });
  });
  it('ignores other requests and other hosts', () => {
    expect(classifyStats(rec('https://www.youtube.com/youtubei/v1/next'))).toBeNull();
    expect(classifyStats(rec(`https://evil.example/api/stats/playback?docid=${VID}`))).toBeNull();
    expect(classifyStats(rec('not a url'))).toBeNull();
  });
  it('marks failed or error responses as not ok', () => {
    expect(classifyStats(pb(VID, 403))!.ok).toBe(false);
    expect(classifyStats(rec(`https://www.youtube.com/api/stats/playback?docid=${VID}`, 0, { status: undefined, finished: false, errorText: 'net::ERR_FAILED' }))).toMatchObject({ ok: false, error: 'net::ERR_FAILED' });
  });
});

describe('watch evidence', () => {
  it('needs playback, watchtime and a final report at the end, for the right video', () => {
    expect(watchRegistered(collectWatchEvidence(VID, [pb(VID), wt(VID), fin(VID)])).ok).toBe(true);
    expect(watchRegistered(collectWatchEvidence(VID, [pb(VID)])).why).toMatch(/watchtime/);
    expect(watchRegistered(collectWatchEvidence(VID, [wt(VID, 500), pb(VID), fin(VID, 100, 500)])).ok).toBe(false);
  });
  it('a missing final report, or one sent mid-video, means a partial history bar', () => {
    expect(watchRegistered(collectWatchEvidence(VID, [pb(VID), wt(VID)])).why).toMatch(/final report/);
    expect(watchRegistered(collectWatchEvidence(VID, [pb(VID), wt(VID), fin(VID, 40)])).ok).toBe(false);
    expect(watchRegistered(collectWatchEvidence(VID, [pb(VID), wt(VID), fin(VID, 99)])).ok).toBe(true);
  });
  it('does not count pings for other videos (autoplay, previews)', () => {
    const ev = collectWatchEvidence(VID, [pb(OTHER), wt(OTHER), fin(OTHER), pb(VID)]);
    expect(watchRegistered(ev).ok).toBe(false);
    expect(ev.otherDocids).toEqual([OTHER]);
  });
});

describe('search evidence', () => {
  const doc = (q: string, status = 200) =>
    rec(searchUrl(q), status, { resourceType: 'Document' });
  it('finds the results document, matching queries loosely', () => {
    expect(findSearchLoad('Lo-Fi  Beats', [doc('lo-fi beats')])).toBeDefined();
    expect(findSearchLoad('c++ & rust?', [doc('c++ & rust?')])).toBeDefined();
  });
  it('rejects failed loads and other queries', () => {
    expect(findSearchLoad('cats', [doc('cats', 500)])).toBeUndefined();
    expect(findSearchLoad('cats', [doc('dogs')])).toBeUndefined();
  });
});

describe('parseVideoId', () => {
  it.each([
    [VID, VID],
    [`https://www.youtube.com/watch?v=${VID}&t=10`, VID],
    [`https://youtu.be/${VID}`, VID],
    [`https://www.youtube.com/shorts/${VID}`, VID],
    [`https://music.youtube.com/watch?v=${VID}`, VID],
    ['too-short', null],
    [`https://example.com/${VID}`, null],
  ])('%s → %s', (input, want) => expect(parseVideoId(input)).toBe(want));
});

describe('unplayableReason', () => {
  it.each([
    ['ERROR', 'Video unavailable', 'removed'],
    ['LOGIN_REQUIRED', 'Sign in to confirm your age', 'age-restricted'],
    ['LOGIN_REQUIRED', 'This video is private', 'private'],
    ['UNPLAYABLE', 'Join this channel to get access to members-only content', 'members-only'],
    ['UNPLAYABLE', 'The uploader has not made this video available in your country', 'region-blocked'],
  ])('%s / %s → %s', (s, r, want) => expect(unplayableReason(s, r)).toBe(want));
});

describe('final report at the end', () => {
  const ev = (cmt: number, len: number) => ({
    videoId: 'padded00001',
    playback: [],
    watchtime: [{ kind: 'watchtime', docid: 'padded00001', status: 204, ok: true, params: { cmt: String(cmt), len: String(len), final: '1' } }],
    otherDocids: [],
  }) as unknown as Parameters<typeof finalAtEnd>[0];

  it('a stream longer than the video: the real end counts (len 214.667, real end 181.721)', () => {
    expect(finalAtEnd(ev(181.623, 214.667))).toBe(false);
    expect(finalAtEnd(ev(181.623, 214.667), 181.721)).toBe(true);
    expect(finalAtEnd(ev(170, 214.667), 181.721)).toBe(false);
    expect(finalAtEnd(ev(99.5, 100), 120)).toBe(true); // a longer "real end" never raises the bar
  });
});
