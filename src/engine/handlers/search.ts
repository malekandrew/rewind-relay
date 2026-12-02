// Search handler (PLAN §6.3). Test D proved a URL-loaded search is recorded.

import type { BrowserDriver, NetRecord } from '../../browser/driver.js';
import * as P from '../../browser/page.js';
import { findSearchLoad, searchUrl } from '../evidence.js';
import { allowSignedOut, sleep, waitFor, type Logger } from '../util.js';
import type { HandlerResult } from './types.js';

export async function replaySearch(b: BrowserDriver, query: string, log: Logger): Promise<HandlerResult> {
  const t0 = Date.now();
  const records: NetRecord[] = [];
  const off = b.onRequestDone((r) => records.push(r));
  const done = (status: HandlerResult['status'], reason?: string, evidence?: unknown): HandlerResult => ({
    status,
    ...(reason ? { reason } : {}),
    ...(evidence ? { evidence } : {}),
    ms: Date.now() - t0,
  });

  try {
    const url = searchUrl(query);
    log(`open ${url}`);
    await b.navigate(url);

    const challenge = await b.evaluate<string | null>(P.CHALLENGE);
    if (challenge) return done('failed', `blocked: ${challenge}`);

    const state = await waitFor(
      'search results',
      async () => {
        const s = await b.evaluate<P.SearchPageState>(P.SEARCH_STATE);
        return s.isResultsPage && s.resultCount > 0 ? s : null;
      },
      20_000,
    ).catch(() => null);
    if (!state) {
      // Some queries legitimately return nothing; the search is still logged.
      log('no results rendered (may be a no-results query)');
    }
    const loggedIn = state?.loggedIn ?? (await b.evaluate<P.Identity>(P.IDENTITY)).loggedIn;
    if (!loggedIn && !allowSignedOut()) return done('failed', 'not signed in to YouTube');

    await sleep(1_000);
    const load = findSearchLoad(query, records);
    const evidence = { query, document: load ? { url: load.url, status: load.status } : null, results: state?.resultCount ?? 0 };
    if (!load) return done('failed', 'results page did not load successfully', evidence);
    log(`results page ${load.status}, ${evidence.results} results rendered`);
    return done('done', loggedIn ? 'results page loaded while signed in' : 'results page loaded (SIGNED OUT smoke test)', evidence);
  } catch (e) {
    return done('failed', (e as Error).message);
  } finally {
    off();
  }
}
