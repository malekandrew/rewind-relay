// Typed calls to the service API (src/server/app.ts).

export type JobStatus = 'draft' | 'ready' | 'running' | 'paused' | 'completed';
export type EntryStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';

export type ReplayType = 'videos' | 'music' | 'searches' | 'music_searches' | 'posts' | 'subscriptions' | 'library';
/** Data a rule needs (src/settings.ts RULE_REQUIRES). */
export type Requirement = 'watch' | 'watch:music' | 'search' | 'search:music' | 'post' | 'subscriptions' | 'music_library';
export interface TypeCount {
  done: number;
  left: number;
  failed: number;
  /** Items this type would add if it were turned on. */
  off: number;
}

export interface Settings {
  videos: 'unique' | 'all';
  searches: 'unique' | 'all';
  includeVideos: boolean;
  includeMusic: boolean;
  includeSearches: boolean;
  includeMusicSearches: boolean;
  includePosts: boolean;
  includeSubscriptions: boolean;
  includeLibrary: boolean;
  subscribeAfterWatches: number;
  actionsAtStart: boolean;
  actionDelaySec: number;
  subscribesPerHour: number;
  librarySavesPerHour: number;
  order: 'merged' | 'separate';
  /** Only this period of history: ISO dates (UTC), until not included; null = no limit. */
  rangeFrom: string | null;
  rangeUntil: string | null;
  delayMinSec: number;
  delayMaxSec: number;
  hourlyCap: number;
  dailyCap: number;
  quietHours: [number, number] | null;
  breakEvery: number;
  breakMinSec: number;
  breakMaxSec: number;
  introSec: number;
  leadSec: number;
  settleSec: number;
  musicVideos: 'quick' | 'full';
  musicSite: 'music' | 'www';
  musicLeadSec: number;
  musicIntroSec: number;
  maxConsecutiveFailures: number;
  guardEvery: number;
  spotCheckEvery: number;
  spotCheckSize: number;
  fullBarPct: number;
}

export interface RunnerState {
  jobId: number | null;
  phase: 'idle' | 'starting' | 'running' | 'pausing';
  entryId: number | null;
  step: string | null;
  error: string | null;
}

export interface Identity {
  email: string | null;
  channelName: string | null;
  brand: boolean;
  avatarUrl: string | null;
  confirmedAt: string;
}

export interface JobSummary {
  id: number;
  name: string;
  status: JobStatus;
  pause_reason: string | null;
  created_at: string;
  profile: string;
  confirmed: boolean;
  identity: Identity | null;
  counts: Partial<Record<EntryStatus, number>>;
  total: number;
  firstTime: string | null;
  lastTime: string | null;
  reached: string | null;
  estimateSec: number;
  live: RunnerState | null;
}

export interface EntryView {
  id: number;
  seq: number | null;
  kind: 'watch' | 'search' | 'post' | 'other' | 'subscribe' | 'library_add';
  source: 'youtube' | 'music';
  channel_id: string | null;
  time_basis: 'exact' | 'inferred';
  /** A library save that runs inside this watch. */
  host_id: number | null;
  source_time: string;
  video_id: string | null;
  query: string | null;
  post_id: string | null;
  title: string | null;
  channel: string | null;
  status: EntryStatus;
  skip_reason: string | null;
  attempts: number;
  last_error: string | null;
  finished_at: string | null;
  evidence: Record<string, unknown> | null;
}

export interface EventRow {
  id: number;
  entry_id: number | null;
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface ImportRow {
  id: number;
  kind: string;
  filename: string;
  imported_at: string;
  counts: Record<string, number | string>;
}

export interface Overview extends JobSummary {
  settings: Settings;
  byKindStatus: Record<string, Record<string, number>>;
  bySkipReason: Record<string, number>;
  plan: { videos: number; music: number; posts: number; searches: number; subscriptions: number; library: number; libraryRides: number };
  /** What the migration's files hold. */
  data: Requirement[];
  /** Rules whose data isn't there, with what's missing. */
  unavailable: Partial<Record<keyof Settings, Requirement[]>>;
  types: Record<ReplayType, TypeCount>;
  imports: ImportRow[];
  estimateNonstopSec: number;
  current: EntryView | null;
  next: EntryView | null;
  hourly: number[];
  last24h: number;
  recent: EventRow[];
}

export interface AccountCheck {
  signedIn: boolean;
  identityKey: string | null;
  email: string | null;
  channelName: string | null;
  brand: boolean;
  avatarUrl: string | null;
  history: 'on' | 'off' | null;
}

export interface SystemInfo {
  chrome: { up: boolean; version?: string; profile: string | null };
  liveView: boolean;
  database: boolean;
  runner: RunnerState;
  cliRunner: boolean;
  notifications: { on: boolean; last: NotifyLast | null };
}

export interface NotifyLast {
  at: string;
  ok: boolean;
  event: 'paused' | 'completed' | 'error' | 'test';
  error?: string;
}

export interface NotifyConfig {
  url: string;
  format: 'ntfy' | 'json';
  onPause: boolean;
  onFinish: boolean;
  last: NotifyLast | null;
}

export interface EntriesPage {
  rows: EntryView[];
  total: number;
  byStatus: Partial<Record<EntryStatus, number>>;
  offset: number;
  limit: number;
}

export type Push =
  | { type: 'job'; jobId: number }
  | { type: 'event'; jobId: number; event: EventRow }
  | { type: 'item'; jobId: number; entryId: number }
  | { type: 'step'; jobId: number; entryId: number; message: string };

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Set by the app: called on 401 so it can show the sign-in screen. */
export let onUnauthorized: () => void = () => {};
export const setOnUnauthorized = (fn: () => void) => (onUnauthorized = fn);

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (body instanceof Blob || body instanceof ArrayBuffer || body instanceof Uint8Array) {
    init.body = body as BodyInit;
    (init.headers as Record<string, string>)['content-type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  const r = await fetch(url, init);
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (r.status === 401 && !url.startsWith('/api/login')) onUnauthorized();
  if (!r.ok) throw new ApiError(r.status, (data as { error?: string } | null)?.error ?? `${r.status} ${r.statusText}`);
  return data as T;
}

/** Binary upload with progress (fetch can't report upload progress). `onSent` fires once the
 *  whole body is sent and the server is working on it. */
export function uploadWithProgress<T>(url: string, body: Blob | Uint8Array, onProgress: (sent: number, total: number) => void, onSent: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.setRequestHeader('content-type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total);
    x.upload.onload = () => onSent();
    x.onerror = () => reject(new Error('the connection to the server was lost'));
    x.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(x.responseText);
      } catch {
        /* not JSON */
      }
      if (x.status === 401) onUnauthorized();
      if (x.status < 200 || x.status >= 300) reject(new ApiError(x.status, (data as { error?: string } | null)?.error ?? `${x.status} ${x.statusText}`));
      else resolve(data as T);
    };
    x.send(body as XMLHttpRequestBodyInit);
  });
}

export const get = <T>(url: string) => api<T>('GET', url);
export const post = <T>(url: string, body?: unknown) => api<T>('POST', url, body ?? {});
export const patch = <T>(url: string, body: unknown) => api<T>('PATCH', url, body);
export const put = <T>(url: string, body: unknown) => api<T>('PUT', url, body);
export const del = <T>(url: string) => api<T>('DELETE', url);
