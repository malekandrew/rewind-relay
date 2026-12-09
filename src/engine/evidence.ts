// Turns observed network requests into proof that YouTube registered an item (PLAN §6.4).
// Pure functions: unit-tested without a browser.

import type { NetRecord } from '../browser/driver.js';

export type StatsKind = 'playback' | 'watchtime';

export interface StatsHit {
  kind: StatsKind;
  docid: string | undefined;
  status: number | undefined;
  ok: boolean;
  error?: string;
  /** Position fields YouTube reports (seconds): segment start/end, current time, length, state. */
  params?: Record<string, string>;
}

const STATS_PARAMS = ['st', 'et', 'cmt', 'len', 'state', 'final', 'rt'];

export interface WatchEvidence {
  videoId: string;
  playback: StatsHit[];
  watchtime: StatsHit[];
  /** Stats pings seen for other videos (autoplay, previews). Kept for debugging. */
  otherDocids: string[];
}

const isOk = (r: NetRecord) => r.finished && r.status !== undefined && r.status >= 200 && r.status < 400;

/** Classify a YouTube playback-reporting request, or return null if it isn't one. */
export function classifyStats(r: NetRecord): StatsHit | null {
  let u: URL;
  try {
    u = new URL(r.url);
  } catch {
    return null;
  }
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
  let kind: StatsKind;
  if (u.pathname === '/api/stats/playback') kind = 'playback';
  else if (u.pathname === '/api/stats/watchtime') kind = 'watchtime';
  else return null;
  const hit: StatsHit = { kind, docid: u.searchParams.get('docid') ?? undefined, status: r.status, ok: isOk(r) };
  if (r.errorText) hit.error = r.errorText;
  const params: Record<string, string> = {};
  for (const k of STATS_PARAMS) {
    const v = u.searchParams.get(k);
    if (v !== null) params[k] = v;
  }
  if (Object.keys(params).length) hit.params = params;
  return hit;
}

export function collectWatchEvidence(videoId: string, records: NetRecord[]): WatchEvidence {
  const ev: WatchEvidence = { videoId, playback: [], watchtime: [], otherDocids: [] };
  for (const r of records) {
    const hit = classifyStats(r);
    if (!hit) continue;
    if (hit.docid !== videoId) {
      if (hit.docid && !ev.otherDocids.includes(hit.docid)) ev.otherDocids.push(hit.docid);
      continue;
    }
    ev[hit.kind].push(hit);
  }
  return ev;
}

/** A `final=1` watchtime ping sent with the player at the end of the video. */
export function finalAtEnd(ev: WatchEvidence, realEnd?: number): boolean {
  return ev.watchtime.some((h) => {
    if (!h.ok || h.params?.final !== '1') return false;
    const cmt = Number(h.params.cmt);
    let len = Number(h.params.len);
    // Some videos' stream runs on past their real end, and the reports carry that longer
    // length (len 214.667 for a 182 s video, 2026-12-09); stopping at the real end gives a full bar.
    if (realEnd !== undefined && realEnd > 0 && realEnd < len) len = realEnd;
    return Number.isFinite(cmt) && Number.isFinite(len) && len > 0 && cmt >= len - 1.5;
  });
}

/**
 * A watch counts as registered when YouTube accepted a playback ping (the history entry),
 * watchtime pings, and the player's final report with the video at its end. Without that
 * final report the history shows only a ~10% bar (2026-12-02: 0 of ~50 idle replays had it;
 * 5 of 5 with mouse activity + leaving via the logo had it, all with full bars).
 */
export function watchRegistered(ev: WatchEvidence, realEnd?: number): { ok: boolean; why: string } {
  const pb = ev.playback.some((h) => h.ok);
  const wt = ev.watchtime.some((h) => h.ok);
  if (!pb || !wt) {
    const missing = [!pb && 'playback', !wt && 'watchtime'].filter(Boolean).join(' + ');
    return { ok: false, why: `no accepted ${missing} ping for ${ev.videoId}` };
  }
  if (!finalAtEnd(ev, realEnd)) return { ok: false, why: 'no final report at the end (history bar would be partial)' };
  return { ok: true, why: 'playback + watchtime + final report at the end' };
}

/** Normalize a query the way the planner dedupes them (PLAN §4): lowercase, spaces collapsed. */
export function normalizeQuery(q: string): string {
  return q.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Find the successful document load of /results?search_query=<q>. */
export function findSearchLoad(query: string, records: NetRecord[]): NetRecord | undefined {
  const want = normalizeQuery(query);
  return records.find((r) => {
    if (r.resourceType !== 'Document' || !isOk(r)) return false;
    try {
      const u = new URL(r.url);
      return u.pathname === '/results' && normalizeQuery(u.searchParams.get('search_query') ?? '') === want;
    } catch {
      return false;
    }
  });
}

export function searchUrl(query: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`;
}

export function watchUrl(videoId: string, site: 'www' | 'music' = 'www'): string {
  return `https://${site}.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** Accept a bare video ID or any common YouTube URL form. */
export function parseVideoId(arg: string): string | null {
  if (VIDEO_ID_RE.test(arg)) return arg;
  try {
    const u = new URL(arg);
    const v = u.searchParams.get('v');
    if (v && VIDEO_ID_RE.test(v)) return v;
    const m = u.pathname.match(/^\/(?:shorts\/|live\/|embed\/)?([A-Za-z0-9_-]{11})$/);
    if (m && (u.hostname === 'youtu.be' || u.hostname.endsWith('youtube.com'))) return m[1]!;
  } catch {
    /* not a URL */
  }
  return null;
}
