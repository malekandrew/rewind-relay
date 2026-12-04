// Subscribe handler (PLAN §12.2): channel page → real click on Subscribe (notification bell left
// as YouTube's default) → reload and read the subscription state from the page's own data.
// Idempotent: already subscribed → done with evidence.already. Never unsubscribes.

import type { BrowserDriver, NetRecord } from '../../browser/driver.js';
import * as P from '../../browser/page.js';
import { allowSignedOut, sleep, waitFor, type Logger } from '../util.js';
import type { HandlerResult } from './types.js';

/** A failure reason that means YouTube said no (a limit, or the click didn't stick): the runner
 *  pauses the job instead of moving on. */
export const REFUSED = 'refused:';

const SUBSCRIBE_API = '/youtubei/v1/subscription/subscribe';

export const channelUrl = (channelId: string) => `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`;

/** Wait for the header button and for it to stop moving (the banner and links load late and push
 *  it down: a click read too early misses, 2026-12 spike). */
async function stableState(b: BrowserDriver, channelId: string): Promise<P.SubscribeState> {
  let s = await waitFor('Subscribe button', async () => {
    const x = await b.evaluate<P.SubscribeState>(P.subscribeState(channelId));
    return x.button ? x : null;
  }, 20_000, 150);
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    const n = await b.evaluate<P.SubscribeState>(P.subscribeState(channelId));
    const same = n.button && s.button && Math.abs(n.button.x - s.button.x) < 1 && Math.abs(n.button.y - s.button.y) < 1;
    s = n;
    if (same) break;
  }
  return s;
}

export async function replaySubscribe(b: BrowserDriver, channelId: string, log: Logger): Promise<HandlerResult> {
  const t0 = Date.now();
  const records: NetRecord[] = [];
  const off = b.onRequestDone((r) => records.push(r));
  const ms = () => Date.now() - t0;
  const evidence: Record<string, unknown> = { channelId };
  const result = (status: HandlerResult['status'], reason?: string): HandlerResult => ({
    status,
    ...(reason ? { reason } : {}),
    evidence,
    ms: ms(),
  });
  try {
    const url = channelUrl(channelId);
    log(`open ${url}`);
    await b.navigate(url);
    const challenge = await b.evaluate<string | null>(P.CHALLENGE);
    if (challenge) return result('failed', `blocked: ${challenge}`);
    const id = await b.evaluate<P.Identity>(P.IDENTITY);
    if (!id.loggedIn && !allowSignedOut()) return result('failed', 'not signed in to YouTube');
    const doc = records.find((r) => r.resourceType === 'Document' && r.url.includes(channelId));
    if (doc && (doc.status ?? 0) >= 400) return result('skipped', `channel unavailable (${doc.status})`);

    let before: P.SubscribeState;
    try {
      before = await stableState(b, channelId);
    } catch {
      return result('skipped', 'channel unavailable (no Subscribe button)');
    }
    if (before.subscribed === null) return result('failed', 'could not read the subscription state from the channel page');
    if (before.subscribed) {
      evidence.already = true;
      log('already subscribed');
      return result('done', 'already subscribed');
    }

    log('click Subscribe');
    await b.clickAt(before.button!.x, before.button!.y);
    const call = await waitFor(
      'subscribe request',
      async () => records.find((r) => r.method === 'POST' && r.url.includes(SUBSCRIBE_API)) ?? null,
      10_000,
      100,
    ).catch(() => null);
    // Let the button settle and any toast or dialog show.
    await sleep(800);
    const notices = await b.evaluate<string[]>(P.NOTICES).catch(() => []);
    evidence.request = call ? { status: call.status ?? null, finished: call.finished } : null;
    if (notices.length) evidence.notices = notices;
    if (notices.length) log(`YouTube says: ${notices.join(' | ')}`);
    const say = notices.length ? ` (YouTube says: ${notices.join(' | ')})` : '';
    if (!call) return result('failed', `${REFUSED} the click sent no subscribe request${say}`);
    if (!call.finished || (call.status ?? 0) >= 400)
      return result('failed', `${REFUSED} subscribe request answered ${call.status ?? call.errorText ?? 'nothing'}${say}`);

    // Proof: the state the page loads with, after a reload.
    await b.navigate(channelUrl(channelId));
    const after = await waitFor(
      'subscription state',
      async () => {
        const s = await b.evaluate<P.SubscribeState>(P.subscribeState(channelId));
        return s.subscribed !== null ? s : null;
      },
      15_000,
      200,
    ).catch(() => null);
    evidence.afterReload = after?.subscribed ?? null;
    if (!after?.subscribed) return result('failed', `${REFUSED} still not subscribed after a reload${say}`);
    log('subscribed (confirmed after a reload)');
    return result('done', 'subscribed');
  } catch (e) {
    return result('failed', (e as Error).message);
  } finally {
    off();
  }
}
