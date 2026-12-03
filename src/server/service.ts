// The service's single runner (PLAN §6.1, §8: one job at a time). Starts and pauses jobs for the
// API, resumes a job that was running when the service stopped, and fans live progress out to
// the dashboard (SSE).

import { EventEmitter } from 'node:events';
import { ensureProfile, type CdpAddr } from '../browser/chrome.js';
import { acquireLock } from '../engine/lock.js';
import { browserTarget, runJob, type ReplayTarget, type RunSummary, type RunnerUpdate } from '../engine/runner.js';
import { addEvent, jobStats, listJobs, mustGetJob, updateJob, type Db } from '../store/db.js';
import type { Notifier } from './notify.js';

export type Push =
  | (RunnerUpdate & { jobId: number })
  /** Something about the job changed (status, counts, settings): refetch it. */
  | { type: 'job'; jobId: number };

export interface RunnerState {
  jobId: number | null;
  phase: 'idle' | 'starting' | 'running' | 'pausing';
  entryId: number | null;
  step: string | null;
  error: string | null;
}

export interface ServiceDeps {
  db: Db;
  dbPath: string;
  cdp: CdpAddr;
  log?: (m: string) => void;
  /** Tests replace Chrome with a fake. */
  makeTarget?: (cdp: CdpAddr, log: (m: string) => void) => Promise<ReplayTarget>;
  ensureProfile?: (cdp: CdpAddr, profile: string, log: (m: string) => void) => Promise<void>;
  runOptions?: { sleep?: (ms: number, signal?: AbortSignal) => Promise<void> };
  notifier?: Notifier;
}

export class Service extends EventEmitter<{ push: [Push] }> {
  state: RunnerState = { jobId: null, phase: 'idle', entryId: null, step: null, error: null };
  private ac: AbortController | null = null;
  /** The item being replayed and its skip switch ("Skip this one"). */
  private item: { entryId: number; ac: AbortController } | null = null;
  private running: Promise<RunSummary | null> | null = null;
  private shuttingDown = false;
  private log: (m: string) => void;

  constructor(private deps: ServiceDeps) {
    super();
    this.setMaxListeners(100);
    this.log = deps.log ?? (() => {});
  }

  notify(jobId: number) {
    this.emit('push', { type: 'job', jobId });
  }

  isBusy() {
    return this.state.phase !== 'idle';
  }

  /** Start or resume a job. Resolves once the runner is under way (not when it finishes). */
  async start(jobId: number): Promise<void> {
    const { db } = this.deps;
    const job = mustGetJob(db, jobId);
    if (this.isBusy()) {
      if (this.state.jobId === jobId) return;
      throw new ServiceError(409, `Another migration is running (#${this.state.jobId}). Pause it first.`);
    }
    if (!job.expected_identity) throw new ServiceError(400, 'Confirm the account in the live browser first.');
    if (job.status === 'completed') throw new ServiceError(400, 'Nothing left to replay.');

    this.state = { jobId, phase: 'starting', entryId: null, step: 'Preparing the browser', error: null };
    this.notify(jobId);
    let release: (() => void) | null = null;
    let target: ReplayTarget | null = null;
    try {
      release = acquireLock(this.deps.dbPath, 'the dashboard runner');
      await (this.deps.ensureProfile ?? ensureProfile)(this.deps.cdp, job.profile, this.log);
      target = await (this.deps.makeTarget ?? browserTarget)(this.deps.cdp, this.log);
    } catch (e) {
      release?.();
      const msg = (e as Error).message;
      this.state = { jobId: null, phase: 'idle', entryId: null, step: null, error: msg };
      addEvent(db, jobId, 'error', `could not start: ${msg}`);
      this.notify(jobId);
      throw new ServiceError(503, msg);
    }

    const ac = new AbortController();
    this.ac = ac;
    this.state.phase = 'running';
    this.state.step = null;
    this.running = runJob(db, jobId, target, {
      signal: ac.signal,
      log: (m) => this.log(`[job ${jobId}] ${m}`),
      ...this.deps.runOptions,
      itemSignal: (entryId) => {
        this.item = { entryId, ac: new AbortController() };
        return this.item.ac.signal;
      },
      onUpdate: (u) => {
        if (u.type === 'item') {
          this.state.entryId = u.entryId;
          this.state.step = null;
        } else if (u.type === 'step') this.state.step = u.message;
        this.emit('push', { ...u, jobId });
        if (u.type === 'event') this.notify(jobId);
      },
    })
      .then(
        (r) => {
          this.announce(jobId, r);
          return r;
        },
        (e: Error) => {
          this.log(`runner crashed: ${e.message}`);
          this.alert(jobId, 'error', 'stopped with an error', e.message);
          return null;
        },
      )
      .finally(async () => {
        await target!.close().catch(() => undefined);
        release!();
        // On shutdown, leave the job "running" so the next boot resumes it (PLAN §9, M4).
        if (this.shuttingDown && mustGetJob(db, jobId).status === 'paused' && mustGetJob(db, jobId).pause_reason === 'Stopped by user')
          updateJob(db, jobId, { status: 'running', pause_reason: null });
        this.state = { jobId: null, phase: 'idle', entryId: null, step: null, error: null };
        this.ac = null;
        this.item = null;
        this.running = null;
        this.notify(jobId);
      });
  }

  /** A pause the job made itself (not the user's Pause) or the end of the job: tell the owner. */
  private announce(jobId: number, r: RunSummary) {
    const job = mustGetJob(this.deps.db, jobId);
    if (r.stop === 'completed' && job.status === 'completed') {
      const by = jobStats(this.deps.db, jobId).byStatus;
      const failed = by.failed ? `, ${by.failed} failed (Retry on the dashboard)` : '';
      this.alert(jobId, 'completed', 'finished', `${by.done ?? 0} replayed${failed}.`);
    } else if (r.stop === 'paused' && job.status === 'paused' && job.pause_reason && !this.shuttingDown)
      this.alert(jobId, 'paused', 'paused', `${job.pause_reason}. Fix it, then press Resume on the dashboard.`);
  }

  private alert(jobId: number, event: 'paused' | 'completed' | 'error', what: string, message: string) {
    const n = this.deps.notifier;
    if (!n) return;
    const job = mustGetJob(this.deps.db, jobId);
    void n.send({ event, jobId, jobName: job.name, title: `Rewind Relay: “${job.name}” ${what}`, message }).then((sent) => {
      if (sent && !sent.ok) addEvent(this.deps.db, jobId, 'warn', `notification not delivered: ${sent.error}`);
    });
  }

  /** "Skip this one": stop the item being replayed now and mark it skipped; the run carries on.
   *  `entryId` guards against skipping the next item by mistake (a late click). */
  skipCurrent(jobId: number, entryId: number): void {
    const it = this.item;
    if (this.state.jobId !== jobId || !it || it.entryId !== entryId || this.state.entryId !== entryId)
      throw new ServiceError(409, 'That item is no longer being replayed.');
    if (!it.ac.signal.aborted) {
      this.state.step = 'Skipping';
      it.ac.abort();
      this.emit('push', { type: 'step', jobId, entryId, message: 'Skipping' });
    }
  }

  /** Pause after the current item. Resolves when the runner has stopped. */
  async pause(jobId: number): Promise<void> {
    if (this.state.jobId !== jobId || !this.ac) {
      // Not running here: a job left "running" by a crash, or a CLI run. Mark it paused.
      const job = mustGetJob(this.deps.db, jobId);
      if (job.status === 'running' && !this.isBusy()) {
        updateJob(this.deps.db, jobId, { status: 'paused', pause_reason: 'Stopped by user' });
        this.notify(jobId);
      }
      return;
    }
    this.state.phase = 'pausing';
    this.notify(jobId);
    this.ac.abort();
    await this.running;
  }

  /** Jobs that were running when the service stopped carry on (PLAN §0). */
  async resumeOnBoot(): Promise<void> {
    const job = listJobs(this.deps.db).find((j) => j.status === 'running');
    if (!job) return;
    this.log(`resuming job #${job.id} "${job.name}" (was running at shutdown)`);
    try {
      await this.start(job.id);
    } catch (e) {
      updateJob(this.deps.db, job.id, { status: 'paused', pause_reason: `Could not resume after restart: ${(e as Error).message}` });
      this.notify(job.id);
      this.alert(job.id, 'paused', 'paused', `Could not resume after the server restarted: ${(e as Error).message}`);
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.ac?.abort();
    await this.running;
  }
}

export class ServiceError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
