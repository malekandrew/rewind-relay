// YouTube Music "Save to library" (PLAN §12.2, §12.3).
//
// - Piggyback: right after the song's own replay on music.youtube.com, on the page that's still
//   open (the player is stopped, its menu still works): `saveToLibrary`.
// - Standalone: open the song on YouTube Music but stop the player the moment it exists, before it
//   sends a playback report (so no listen is recorded), then save it the same way (2026-12 spike).
// Idempotent: already saved → done with evidence.already. Never removes anything.

import type { BrowserDriver, NetRecord } from '../../browser/driver.js';
import * as P from '../../browser/page.js';
import { classifyStats, watchUrl } from '../evidence.js';
import { allowSignedOut, sleep, waitFor, type Logger } from '../util.js';
import { REFUSED } from './subscribe.js';
import type { HandlerResult } from './types.js';

const FEEDBACK_API = '/youtubei/v1/feedback';
export const NO_LIBRARY_OPTION = 'no “Save to library” for it on YouTube Music';

async function openMenu(b: BrowserDriver): Promise<P.LibraryItem | null> {
  // The menu can open before its items are filled in, or empty: close it and try again.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const btn = await waitFor('YouTube Music ⋮ menu', () => b.evaluate<{ x: number; y: number } | null>(P.YTM_MENU_BUTTON), 10_000, 200);
    await b.clickAt(btn.x, btn.y);
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      const item = await b.evaluate<P.LibraryItem | null>(P.YTM_LIBRARY_ITEM);
      if (item) return item;
    }
    await closeMenu(b);
    await sleep(700 * attempt);
  }
  return null;
}

async function closeMenu(b: BrowserDriver): Promise<void> {
  if (!(await b.evaluate<boolean>(P.YTM_MENU_OPEN))) return;
  const btn = await b.evaluate<{ x: number; y: number } | null>(P.YTM_MENU_BUTTON);
  if (btn) await b.clickAt(btn.x, btn.y);
  await sleep(300);
}

/** On a YouTube Music page with the song in the player bar: save it to the library. */
export async function saveToLibrary(b: BrowserDriver, log: Logger): Promise<HandlerResult> {
  const t0 = Date.now();
  const records: NetRecord[] = [];
  const off = b.onRequestDone((r) => records.push(r));
  const evidence: Record<string, unknown> = {};
  const result = (status: HandlerResult['status'], reason?: string): HandlerResult => ({
    status,
    ...(reason ? { reason } : {}),
    evidence,
    ms: Date.now() - t0,
  });
  try {
    const item = await openMenu(b);
    if (!item) {
      await closeMenu(b);
      return result('skipped', NO_LIBRARY_OPTION);
    }
    if (item.saved) {
      evidence.already = true;
      await closeMenu(b);
      log('already in the library');
      return result('done', 'already in the library');
    }
    log('click “Save to library”');
    await b.clickAt(item.x, item.y);
    const call = await waitFor(
      'library request',
      async () => records.find((r) => r.method === 'POST' && r.url.includes(FEEDBACK_API)) ?? null,
      10_000,
      100,
    ).catch(() => null);
    await sleep(500);
    const notices = await b.evaluate<string[]>(P.NOTICES).catch(() => []);
    if (notices.length) evidence.notices = notices;
    evidence.request = call ? { status: call.status ?? null, finished: call.finished } : null;
    const say = notices.length ? ` (YouTube Music says: ${notices.join(' | ')})` : '';
    if (!call) return result('failed', `${REFUSED} the click sent no library request${say}`);
    if (!call.finished || (call.status ?? 0) >= 400)
      return result('failed', `${REFUSED} library request answered ${call.status ?? call.errorText ?? 'nothing'}${say}`);
    // Proof: the menu now offers "Remove from library".
    const again = await openMenu(b);
    await closeMenu(b);
    evidence.savedAfter = again?.saved ?? null;
    if (!again?.saved) return result('failed', `${REFUSED} the song doesn't show as saved${say}`);
    log('saved to the library (the menu now shows it saved)');
    return result('done', 'saved to library');
  } catch (e) {
    return result('failed', (e as Error).message);
  } finally {
    off();
  }
}

/** Save a song without playing it: open it on YouTube Music, stop the player at once, save. */
export async function replayLibraryAdd(b: BrowserDriver, videoId: string, log: Logger): Promise<HandlerResult> {
  const t0 = Date.now();
  const records: NetRecord[] = [];
  const off = b.onRequestDone((r) => records.push(r));
  const played = () =>
    records.some((r) => {
      const h = classifyStats(r);
      return !!h && h.kind === 'playback';
    });
  const fail = (status: HandlerResult['status'], reason: string, extra: object = {}): HandlerResult => ({
    status,
    reason,
    evidence: { site: 'music', played: played(), ...extra },
    ms: Date.now() - t0,
  });
  try {
    const url = watchUrl(videoId, 'music');
    log(`open ${url} (stopping the player before it plays)`);
    // Stop the player while the page is still loading: polling alongside the navigation.
    let stopped = false;
    const nav = b.navigate(url).then(
      () => undefined,
      (e: Error) => e,
    );
    const deadline = Date.now() + 20_000;
    while (!stopped && Date.now() < deadline) {
      stopped = await b.evaluate<boolean>(P.STOP_IF_READY).catch(() => false);
      if (!stopped) await sleep(50);
    }
    const navErr = await nav;
    if (navErr) return fail('failed', navErr.message);
    // The page can start it again as it finishes loading: stop once more.
    await b.evaluate(P.STOP_IF_READY).catch(() => undefined);
    const challenge = await b.evaluate<string | null>(P.CHALLENGE);
    if (challenge) return fail('failed', `blocked: ${challenge}`);
    const id = await b.evaluate<P.Identity>(P.IDENTITY);
    if (!id.loggedIn && !allowSignedOut()) return fail('failed', 'not signed in to YouTube');
    if (!stopped) return fail('failed', 'the YouTube Music player never appeared');
    const play = await b.evaluate<P.Playability>(P.PLAYABILITY).catch(() => null);
    if (play?.status && play.status !== 'OK' && play.status !== 'UNPLAYABLE')
      return fail('skipped', `not available on YouTube Music (${play.status})`);
    log(played() ? 'note: it started playing before it could be stopped' : 'player stopped before playing');
    const r = await saveToLibrary(b, log);
    return {
      ...r,
      evidence: { site: 'music', played: played(), ...(play?.videoId && play.videoId !== videoId && { savedAs: play.videoId }), ...(r.evidence as object) },
      ms: Date.now() - t0,
    };
  } catch (e) {
    return fail('failed', (e as Error).message);
  } finally {
    off();
  }
}
