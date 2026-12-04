// Job commands for `rr` (M1): create, import, settings, preview, run, entries, skip/retry, log.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { activeProfile } from './browser/chrome.js';
import { acquireLock } from './engine/lock.js';
import { browserTarget, runJob } from './engine/runner.js';
import { applyPlan } from './planner/plan.js';
import { estimateSeconds, formatDuration } from './planner/estimate.js';
import { parseSettingArgs, PLAN_KEYS, Settings } from './settings.js';
import {
  createJob,
  jobStats,
  listJobs,
  mustGetJob,
  openDb,
  recentEvents,
  retryEntries,
  queryEntries,
  setUserSkip,
  updateJob,
  type Db,
  type Entry,
  type EntryStatus,
} from './store/db.js';
import { importTakeoutFile } from './takeout/import.js';

export const JOB_USAGE = `
  job create <name> [--profile p]   new migration job (profile = Chrome profile, default $RR_PROFILE or "test")
  job list
  import <job> <file.json...> [--since ISO] [--until ISO]
                             add Takeout files: watch/search history JSON, subscriptions.csv, music library songs.csv
                             (recognised by content; re-importing a file is a no-op);
                             --since/--until keep only items in that time window
  settings <job> [key=value...]   show or change settings (toggles re-plan the job);
                             preset=cautious|balanced|fast|unlimited sets all pacing values; caps 0 = no limit
  preview <job>              counts per kind/status/skip reason, date range, ETA
  run <job> [--limit N]      replay pending items, oldest first; Ctrl-C / SIGTERM stops cleanly
  entries <job> [--status s] [--kind k] [--limit N]
  skip|unskip <job> <id...>  your own skips are never undone by re-planning
  retry <job> --failed | <id...>
  log <job> [--limit N]      the job's event log

env: RR_DB (default /data/rewind-relay.sqlite)`;

const dbPath = () => process.env.RR_DB ?? '/data/rewind-relay.sqlite';
const say = (m = '') => process.stdout.write(m + '\n');
const err = (m: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)}  ${m}\n`);

function takeFlag(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined) throw new Error(`${flag} needs a value`);
  args.splice(i, 2);
  return v;
}
function takeBool(args: string[], flag: string): boolean {
  const i = args.indexOf(flag);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}
const need = (v: string | undefined, what: string): string => {
  if (!v) throw new Error(`missing ${what}`);
  return v;
};
const ids = (args: string[]) =>
  args.map((a) => {
    if (!/^\d+$/.test(a)) throw new Error(`not an entry id: ${a}`);
    return Number(a);
  });

function printPreview(db: Db, jobRef: string) {
  const job = mustGetJob(db, jobRef);
  const st = jobStats(db, job.id);
  const total = Object.values(st.byStatus).reduce((a, b) => a + b, 0);
  say(`Job "${job.name}" (#${job.id}) · ${job.status}${job.pause_reason ? ` · paused: ${job.pause_reason}` : ''}`);
  say(`Profile ${job.profile} · identity ${job.expected_identity ?? '(captured on first run)'}`);
  say(`History ${st.firstTime?.slice(0, 10) ?? '-'} → ${st.lastTime?.slice(0, 10) ?? '-'} · ${total} items`);
  say();
  const statuses = ['pending', 'in_progress', 'done', 'skipped', 'failed'];
  say(['kind'.padEnd(12), ...statuses.map((s) => s.padStart(13))].join(''));
  for (const [kind, m] of Object.entries(st.byKindStatus))
    say([kind.padEnd(12), ...statuses.map((s) => String(m[s] ?? 0).padStart(13))].join(''));
  say(['total'.padEnd(12), ...statuses.map((s) => String(st.byStatus[s] ?? 0).padStart(13))].join(''));
  if (Object.keys(st.bySkipReason).length) {
    say();
    say('Not replayed:');
    for (const [r, n] of Object.entries(st.bySkipReason).sort((a, b) => b[1] - a[1])) say(`  ${r.padEnd(22)}${n}`);
  }
  const pending: Record<string, number> = {};
  for (const [kind, m] of Object.entries(st.byKindStatus)) pending[kind] = (m.pending ?? 0) + (m.in_progress ?? 0);
  const rides = (db.prepare("SELECT COUNT(*) n FROM entries WHERE job_id = ? AND kind = 'library_add' AND host_id IS NOT NULL AND status = 'pending'").get(job.id) as { n: number }).n;
  if (rides) {
    pending.library_add = (pending.library_add ?? 0) - rides;
    pending.library_ride = rides;
  }
  say();
  if (st.reached) say(`Reached: ${st.reached.slice(0, 10)} (newest original date replayed so far)`);
  say(`Estimated time left at current pacing: ${formatDuration(estimateSeconds(pending, job.settings))}`);
}

function printEntries(rows: Entry[]) {
  for (const e of rows) {
    const what =
      e.kind === 'watch'
        ? `${e.video_id ?? '-'}  ${e.title ?? ''}`
        : e.kind === 'search'
          ? `"${e.query}"`
          : e.kind === 'subscribe'
            ? `${e.channel_id ?? '-'}  ${e.title ?? ''}`
            : e.kind === 'library_add'
              ? `${e.video_id ?? '-'}  ${e.title ?? ''}${e.host_id ? ` (inside ${e.host_id})` : ''}`
              : `${e.post_id ?? ''} ${e.title ?? ''}`;
    const why = e.status === 'skipped' ? e.skip_reason : e.status === 'failed' || e.last_error ? e.last_error : '';
    say(
      `${String(e.id).padStart(6)} #${String(e.seq ?? '-').padEnd(6)} ${e.source_time.slice(0, 16)}  ${e.kind.padEnd(11)} ${e.source === 'music' ? '♪' : ' '} ${e.status.padEnd(11)} ${what.slice(0, 70)}${why ? `  [${why}]` : ''}`,
    );
  }
}

export async function jobCommand(cmd: string, args: string[], cdp: { host: string; port: number }): Promise<number | null> {
  const known = ['job', 'import', 'settings', 'preview', 'run', 'entries', 'skip', 'unskip', 'retry', 'log'];
  if (!known.includes(cmd)) return null;
  const db = openDb(dbPath());
  try {
    switch (cmd) {
      case 'job': {
        const sub = args.shift();
        if (sub === 'create') {
          const profile = takeFlag(args, '--profile') ?? process.env.RR_PROFILE ?? 'test';
          const job = createJob(db, need(args[0], 'job name'), profile);
          applyPlan(db, job.id, job.settings);
          say(`created job "${job.name}" (#${job.id}), Chrome profile "${profile}"`);
          return 0;
        }
        if (sub === 'list') {
          for (const j of listJobs(db)) {
            const st = jobStats(db, j.id);
            say(
              `#${j.id} ${j.name.padEnd(20)} ${j.status.padEnd(10)} done ${st.byStatus.done ?? 0} / pending ${st.byStatus.pending ?? 0} / failed ${st.byStatus.failed ?? 0}${j.pause_reason ? `  (${j.pause_reason})` : ''}`,
            );
          }
          return 0;
        }
        throw new Error('usage: rr job create <name> | rr job list');
      }

      case 'import': {
        const since = takeFlag(args, '--since');
        const until = takeFlag(args, '--until');
        const job = mustGetJob(db, need(args.shift(), 'job'));
        if (!args.length) throw new Error('import needs at least one file');
        for (const f of args) {
          const r = importTakeoutFile(db, job.id, readFileSync(f), basename(f), { since, until });
          if (r.duplicateFile) say(`${r.filename}: already imported, nothing to do`);
          else
            say(
              `${r.filename} (${r.fileKind}): ${r.added} added, ${r.alreadyPresent} already present` +
                `${r.counts.invalid ? `, ${r.counts.invalid} unreadable` : ''} · ${JSON.stringify(r.counts)}`,
            );
        }
        if (job.status === 'draft' || job.status === 'completed') updateJob(db, job.id, { status: 'ready' });
        say();
        printPreview(db, String(job.id));
        return 0;
      }

      case 'settings': {
        const job = mustGetJob(db, need(args.shift(), 'job'));
        if (args.length) {
          const patch = parseSettingArgs(args);
          const next = Settings.parse({ ...job.settings, ...patch });
          updateJob(db, job.id, { settings: next });
          if (PLAN_KEYS.some((k) => k in patch)) {
            const n = applyPlan(db, job.id, next);
            say(`re-planned: ${n} entr${n === 1 ? 'y' : 'ies'} changed`);
          }
        }
        say(JSON.stringify(mustGetJob(db, job.id).settings, null, 2));
        return 0;
      }

      case 'preview': {
        printPreview(db, need(args[0], 'job'));
        return 0;
      }

      case 'run': {
        const limitArg = takeFlag(args, '--limit');
        const job = mustGetJob(db, need(args[0], 'job'));
        const chromeProfile = activeProfile();
        if (chromeProfile && chromeProfile !== job.profile)
          throw new Error(
            `job uses Chrome profile "${job.profile}" but Chrome runs "${chromeProfile}" (start it from the dashboard, which switches profiles)`,
          );
        const release = acquireLock(dbPath());
        const ac = new AbortController();
        const stop = (sig: string) => {
          if (ac.signal.aborted) process.exit(130);
          err(`${sig}: stopping after the current item (send again to quit now)`);
          ac.abort();
        };
        process.on('SIGINT', () => stop('SIGINT'));
        process.on('SIGTERM', () => stop('SIGTERM'));
        const target = await browserTarget(cdp, err);
        try {
          const r = await runJob(db, job.id, target, {
            ...(limitArg !== undefined && { limit: Number(limitArg) }),
            signal: ac.signal,
            log: err,
          });
          say(JSON.stringify(r));
          return r.stop === 'paused' ? 4 : 0;
        } finally {
          await target.close().catch(() => undefined);
          release();
        }
      }

      case 'entries': {
        const status = takeFlag(args, '--status');
        const kind = takeFlag(args, '--kind');
        const limit = Number(takeFlag(args, '--limit') ?? 30);
        const job = mustGetJob(db, need(args[0], 'job'));
        const { rows } = queryEntries(db, job.id, { status: status as EntryStatus | undefined, kind }, 0, limit);
        printEntries(rows);
        return 0;
      }

      case 'skip':
      case 'unskip': {
        const job = mustGetJob(db, need(args.shift(), 'job'));
        const n = setUserSkip(db, job.id, ids(args), cmd === 'skip');
        if (cmd === 'unskip') applyPlan(db, job.id, job.settings); // it may now be a duplicate
        say(`${cmd === 'skip' ? 'skipped' : 'unskipped'} ${n}`);
        return 0;
      }

      case 'retry': {
        const all = takeBool(args, '--failed');
        const job = mustGetJob(db, need(args.shift(), 'job'));
        const n = retryEntries(db, job.id, all ? 'failed' : ids(args));
        applyPlan(db, job.id, job.settings);
        if (n && job.status === 'completed') updateJob(db, job.id, { status: 'ready' });
        say(`re-queued ${n}`);
        return 0;
      }

      case 'log': {
        const limit = Number(takeFlag(args, '--limit') ?? 40);
        const job = mustGetJob(db, need(args[0], 'job'));
        for (const e of recentEvents(db, job.id, limit))
          say(`${e.ts.slice(0, 19).replace('T', ' ')}  ${e.level === 'info' ? '    ' : e.level.toUpperCase().padEnd(4)}  ${e.message}`);
        return 0;
      }
    }
    return null;
  } finally {
    db.close();
  }
}
