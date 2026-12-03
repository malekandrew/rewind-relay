// Optional notifications (PLAN §7): a webhook when a migration pauses itself or finishes, so the
// owner hears about it instead of finding it later. Two formats:
// - "ntfy": plain-text body with Title / Priority / Tags headers (ntfy.sh or a self-hosted ntfy;
//   also fine for anything that just wants text).
// - "json": {title, message, event, jobId, jobName} (Home Assistant webhook triggers, n8n, …).
// Failures never affect the migration: they are logged and shown on the System page.

import { z } from 'zod';
import { getAppSetting, setAppSetting, type Db } from '../store/db.js';

export const NotifyConfig = z.object({
  url: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => u === '' || /^https?:\/\//i.test(u), 'must start with http:// or https://')
    .default(''),
  format: z.enum(['ntfy', 'json']).default('ntfy'),
  onPause: z.boolean().default(true),
  onFinish: z.boolean().default(true),
});
export type NotifyConfig = z.infer<typeof NotifyConfig>;

export type NotifyEvent = 'paused' | 'completed' | 'error' | 'test';

export interface NotifyMessage {
  event: NotifyEvent;
  title: string;
  message: string;
  jobId?: number;
  jobName?: string;
}

export interface LastSend {
  at: string;
  ok: boolean;
  event: NotifyEvent;
  error?: string;
}

const KEY = 'notifications';
type Fetch = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;

export class Notifier {
  last: LastSend | null = null;

  constructor(
    private db: Db,
    private opts: { envUrl?: string; fetch?: Fetch; log?: (m: string) => void; timeoutMs?: number } = {},
  ) {}

  /** Saved config; with nothing saved, RR_NOTIFY_URL (if set) as an ntfy-style URL. */
  config(): NotifyConfig {
    const saved = getAppSetting<unknown>(this.db, KEY);
    return NotifyConfig.parse(saved ?? { url: this.opts.envUrl ?? '' });
  }

  save(c: unknown): NotifyConfig {
    const parsed = NotifyConfig.parse(c);
    setAppSetting(this.db, KEY, parsed);
    return parsed;
  }

  /** Sends if configured and the event is switched on. Never throws. */
  async send(m: NotifyMessage, force = false): Promise<LastSend | null> {
    const c = this.config();
    if (!c.url) return null;
    if (!force && ((m.event === 'completed' && !c.onFinish) || ((m.event === 'paused' || m.event === 'error') && !c.onPause))) return null;
    const urgent = m.event === 'paused' || m.event === 'error';
    const init: RequestInit =
      c.format === 'json'
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: m.title, message: m.message, event: m.event, jobId: m.jobId ?? null, jobName: m.jobName ?? null }),
          }
        : {
            method: 'POST',
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              // Header values must be ASCII; the body carries the full text.
              Title: m.title.replace(/[^\x20-\x7e]/g, '?'),
              Priority: urgent ? 'high' : 'default',
              Tags: m.event === 'completed' ? 'white_check_mark' : m.event === 'test' ? 'bell' : 'warning',
            },
            body: m.message,
          };
    const f: Fetch = this.opts.fetch ?? ((u, i) => fetch(u, i));
    const at = new Date().toISOString();
    try {
      const res = await f(c.url, { ...init, signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000) });
      this.last = res.ok ? { at, ok: true, event: m.event } : { at, ok: false, event: m.event, error: `HTTP ${res.status}` };
    } catch (e) {
      // fetch() says only "fetch failed"; the cause has the useful part (ECONNREFUSED, ENOTFOUND…).
      const err = e as Error & { cause?: { code?: string; message?: string } };
      const why = err.name === 'TimeoutError' ? 'no answer in time' : (err.cause?.code ?? err.cause?.message ?? err.message);
      this.last = { at, ok: false, event: m.event, error: why };
    }
    if (!this.last.ok) this.opts.log?.(`notification failed: ${this.last.error}`);
    return this.last;
  }
}
