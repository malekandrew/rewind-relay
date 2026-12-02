// Community post handler (PLAN §6.3): open the post and wait for it to load.

import type { BrowserDriver, NetRecord } from '../../browser/driver.js';
import * as P from '../../browser/page.js';
import { allowSignedOut, sleep, type Logger } from '../util.js';
import type { HandlerResult } from './types.js';

export async function replayPost(b: BrowserDriver, postId: string, log: Logger): Promise<HandlerResult> {
  const t0 = Date.now();
  const records: NetRecord[] = [];
  const off = b.onRequestDone((r) => records.push(r));
  const ms = () => Date.now() - t0;
  try {
    const url = `https://www.youtube.com/post/${encodeURIComponent(postId)}`;
    log(`open ${url}`);
    await b.navigate(url);
    const challenge = await b.evaluate<string | null>(P.CHALLENGE);
    if (challenge) return { status: 'failed', reason: `blocked: ${challenge}`, ms: ms() };
    const id = await b.evaluate<P.Identity>(P.IDENTITY);
    if (!id.loggedIn && !allowSignedOut()) return { status: 'failed', reason: 'not signed in to YouTube', ms: ms() };
    await sleep(2_000);
    const doc = records.find((r) => r.resourceType === 'Document' && r.url.includes(`/post/${postId}`));
    if (!doc || !doc.finished || (doc.status ?? 0) >= 400)
      return { status: 'skipped', reason: `post unavailable (${doc?.status ?? 'no response'})`, ms: ms() };
    return { status: 'done', reason: 'post page loaded', evidence: { url: doc.url, status: doc.status }, ms: ms() };
  } catch (e) {
    return { status: 'failed', reason: (e as Error).message, ms: ms() };
  } finally {
    off();
  }
}
