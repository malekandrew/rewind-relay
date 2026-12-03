#!/usr/bin/env node
// Rewind Relay service (PLAN §1): the dashboard, the API and the one runner. supervisord keeps
// it running; on start it resumes a job that was running when it stopped.

import { dirname, join } from 'node:path';
import { Auth } from './server/auth.js';
import { buildApp } from './server/app.js';
import { Notifier } from './server/notify.js';
import { Service } from './server/service.js';
import { openDb } from './store/db.js';

const env = process.env;
const log = (m: string) => process.stdout.write(`${new Date().toISOString().slice(0, 19).replace('T', ' ')}  ${m}\n`);

async function main() {
  const dbPath = env.RR_DB ?? '/data/rewind-relay.sqlite';
  const cdp = { host: env.RR_CDP_HOST ?? '127.0.0.1', port: Number(env.RR_CDP_PORT ?? 9222) };
  const password = env.RR_PASSWORD || env.VNC_PASSWORD || '';
  if (!env.RR_PASSWORD) log('RR_PASSWORD is not set: the dashboard uses VNC_PASSWORD as its password');

  const db = openDb(dbPath);
  const auth = new Auth(password, join(dirname(dbPath), 'session.key'));
  const notifier = new Notifier(db, { ...(env.RR_NOTIFY_URL && { envUrl: env.RR_NOTIFY_URL }), log });
  const service = new Service({ db, dbPath, cdp, log, notifier });
  const app = await buildApp({
    db,
    service,
    auth,
    cdp,
    notifier,
    ...(env.RR_WEB_ROOT && { webRoot: env.RR_WEB_ROOT }),
    novnc: env.VNC_PASSWORD
      ? { dir: env.RR_NOVNC_DIR ?? '/usr/share/novnc', port: Number(env.RR_NOVNC_PORT ?? 6080), password: env.VNC_PASSWORD }
      : null,
  });

  const port = Number(env.RR_PORT ?? 8080);
  await app.listen({ host: env.RR_HOST ?? '0.0.0.0', port });
  log(`dashboard on http://0.0.0.0:${port}`);

  let stopping = false;
  const stop = async (sig: string) => {
    if (stopping) process.exit(130);
    stopping = true;
    log(`${sig}: finishing the current item, then stopping`);
    await service.shutdown();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));

  // Chrome may still be starting under supervisord: give it a moment.
  setTimeout(() => void service.resumeOnBoot(), 3_000);
}

main().catch((e: Error) => {
  log(`fatal: ${e.message}`);
  process.exit(1);
});
