#!/usr/bin/env node
// `rr`: command line for experiments and admin (PLAN §3).
// Progress goes to stderr; the final result is JSON on stdout.

import { writeFile } from 'node:fs/promises';
import { browserVersion, connect, type BrowserDriver } from './browser/driver.js';
import * as P from './browser/page.js';
import { parseVideoId } from './engine/evidence.js';
import { replayLibraryAdd, saveToLibrary } from './engine/handlers/library.js';
import { replaySearch } from './engine/handlers/search.js';
import { replaySubscribe } from './engine/handlers/subscribe.js';
import { replayWatch } from './engine/handlers/watch.js';
import { JOB_USAGE, jobCommand } from './jobs-cli.js';

const USAGE = `usage: rr <command> [args]

  status                     Chrome version and whether DevTools is reachable
  whoami                     open YouTube and show the signed-in identity (ytcfg)
  replay-one <videoId|url> [--intro s] [--lead s] [--no-activity] [--exit logo|blank]
                             replay one watch: play the first --intro s (default 4), seek to
                             --lead s before the end (default 3), play out, check it registered
  search-one "<query>"       replay one search and check it loaded signed in
  subscribe-one <channelId>  subscribe to one channel (UC…) and confirm it after a reload
  library-one <videoId> [--host]
                             save one song to the YouTube Music library without playing it
                             (--host: replay it on YouTube Music first, then save, as a piggyback)
  screenshot [file.png]      save a screenshot of the Chrome tab

env: RR_CDP_HOST (default 127.0.0.1), RR_CDP_PORT (default 9222),
     RR_ALLOW_SIGNED_OUT=1 (smoke tests only: run handlers without a signed-in account)
${JOB_USAGE}`;

const cdp = { host: process.env.RR_CDP_HOST ?? '127.0.0.1', port: Number(process.env.RR_CDP_PORT ?? 9222) };
const log = (m: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)}  ${m}\n`);
const out = (v: unknown) => process.stdout.write(JSON.stringify(v, null, 2) + '\n');

async function withBrowser<T>(fn: (b: BrowserDriver) => Promise<T>): Promise<T> {
  const b = await connect(cdp);
  try {
    return await fn(b);
  } finally {
    await b.close();
  }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  if (cmd) {
    const handled = await jobCommand(cmd, args, cdp);
    if (handled !== null) return handled;
  }
  switch (cmd) {
    case 'status': {
      out(await browserVersion(cdp));
      return 0;
    }
    case 'whoami': {
      return withBrowser(async (b) => {
        await b.navigate('https://www.youtube.com/');
        const id = await b.evaluate<P.Identity>(P.IDENTITY);
        out(id);
        return id.loggedIn ? 0 : 3;
      });
    }
    case 'replay-one': {
      const num = (flag: string) => {
        const i = args.indexOf(flag);
        if (i < 0) return undefined;
        const v = Number(args[i + 1]);
        if (!Number.isFinite(v) || v < 0) throw new Error(`${flag} needs a number of seconds`);
        args.splice(i, 2);
        return v;
      };
      const introSec = num('--intro');
      const leadSec = num('--lead');
      const noActivity = args.indexOf('--no-activity');
      if (noActivity >= 0) args.splice(noActivity, 1);
      const exitArg = (() => {
        const i = args.indexOf('--exit');
        if (i < 0) return undefined;
        const v = args[i + 1];
        if (v !== 'logo' && v !== 'blank') throw new Error('--exit needs logo or blank');
        args.splice(i, 2);
        return v;
      })();
      const id = args[0] ? parseVideoId(args[0]) : null;
      if (!id) throw new Error('replay-one needs a video ID or YouTube URL');
      const r = await withBrowser((b) =>
        replayWatch(b, id, log, {
          ...(introSec !== undefined && { introSec }),
          ...(leadSec !== undefined && { leadSec }),
          ...(noActivity >= 0 && { activity: false }),
          ...(exitArg && { exit: exitArg }),
        }),
      );
      out(r);
      return r.status === 'failed' ? 1 : 0;
    }
    case 'search-one': {
      const q = args.join(' ').trim();
      if (!q) throw new Error('search-one needs a query');
      const r = await withBrowser((b) => replaySearch(b, q, log));
      out(r);
      return r.status === 'failed' ? 1 : 0;
    }
    case 'subscribe-one': {
      const id = (args[0] ?? '').trim();
      if (!/^UC[A-Za-z0-9_-]{22}$/.test(id)) throw new Error('subscribe-one needs a channel ID (UC…)');
      const r = await withBrowser((b) => replaySubscribe(b, id, log));
      out(r);
      return r.status === 'failed' ? 1 : 0;
    }
    case 'library-one': {
      const host = args.includes('--host');
      const id = parseVideoId(args.filter((a) => a !== '--host')[0] ?? '');
      if (!id) throw new Error('library-one needs a video ID');
      const r = await withBrowser(async (b) => {
        if (!host) return replayLibraryAdd(b, id, log);
        const w = await replayWatch(b, id, log, { site: 'music' });
        if (w.status !== 'done') return w;
        return { ...(await saveToLibrary(b, log)), watch: w.status };
      });
      out(r);
      return r.status === 'failed' ? 1 : 0;
    }
    case 'screenshot': {
      const file = args[0] ?? 'screenshot.png';
      await withBrowser(async (b) => writeFile(file, await b.screenshot()));
      log(`wrote ${file}`);
      return 0;
    }
    default:
      process.stderr.write(USAGE + '\n');
      return cmd && !['-h', '--help', 'help'].includes(cmd) ? 2 : 0;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    log(`error: ${e.message}`);
    process.exit(1);
  },
);
