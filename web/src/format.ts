// Number, date and label formatting shared by the screens.

import type { EntryStatus, EntryView, JobSummary } from './api';

export const fmt = (n: number | undefined | null) => (n ?? 0).toLocaleString('en-US');

export function duration(sec: number): string {
  if (!sec) return '0 min';
  if (sec < 90) return `${Math.round(sec)} s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} m`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthYear = (iso: string | null) => (iso ? `${MONTHS[new Date(iso).getMonth()]} ${new Date(iso).getFullYear()}` : '–');
export const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '–');
export const dayTime = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const finishesAt = (sec: number) => {
  const d = new Date(Date.now() + sec * 1000);
  const sameDay = d.toDateString() === new Date().toDateString();
  return `${sameDay ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · ~${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

export const LETTER_COLORS = ['#7B61C7', '#0B8043', '#C2185B', '#1565C0', '#EF6C00', '#00838F', '#6D4C41'];
export const letterColor = (id: number) => LETTER_COLORS[id % LETTER_COLORS.length]!;
export const letter = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

export const STATUS_LABEL: Record<EntryStatus, string> = {
  pending: 'Pending',
  in_progress: 'Replaying',
  done: 'Done',
  skipped: 'Skipped',
  failed: 'Failed',
};
export const STATUS_DOT: Record<EntryStatus, string> = {
  pending: '#909090',
  in_progress: '#FF4E45',
  done: '#2BA640',
  skipped: '#717171',
  failed: '#F9AB00',
};

const SKIP_LABEL: Record<string, string> = {
  'auto:ad': 'Ad',
  'auto:removed': 'Removed or private',
  'auto:ask_youtube': '“Ask YouTube”',
  'auto:other': 'Not replayable',
  'auto:duplicate': 'Older repeat',
  'auto:toggle_videos': 'Videos turned off',
  'auto:toggle_music': 'Music turned off',
  'auto:toggle_searches': 'Searches turned off',
  'auto:toggle_music_searches': 'Music searches turned off',
  'auto:toggle_posts': 'Posts turned off',
  user: 'Skipped by you',
};
export const skipLabel = (r: string | null) => (r ? (SKIP_LABEL[r] ?? r.replace(/^auto:/, '')) : '');

export const entryTitle = (e: EntryView) =>
  e.kind === 'search' ? `Search: “${e.query}”` : e.kind === 'post' ? (e.title ?? `Post ${e.post_id}`) : (e.title ?? e.video_id ?? 'Video');

export const entrySub = (e: EntryView) =>
  e.kind === 'search' ? (e.source === 'music' ? 'YouTube Music search' : 'YouTube search') : [e.channel, e.source === 'music' ? 'Music' : null].filter(Boolean).join(' · ');

/** What proved it (or why not), in a few words. */
export function evidenceText(e: EntryView): string {
  if (e.status === 'skipped') return skipLabel(e.skip_reason);
  if (e.status === 'failed') return e.last_error ?? 'Failed';
  if (e.status === 'pending') return e.last_error ? `Last try: ${e.last_error}` : '';
  if (e.status === 'in_progress') return 'Replaying now';
  const ev = e.evidence as { watchtime?: { ok?: boolean; params?: { final?: string } }[]; results?: number } | null;
  if (e.kind === 'watch')
    return ev?.watchtime?.some((h) => h.ok && h.params?.final === '1') ? 'Full watch confirmed by YouTube' : 'Confirmed by YouTube';
  if (e.kind === 'search') return ev?.results !== undefined ? `Results page loaded (${ev.results} results)` : 'Results page loaded';
  return 'Opened';
}

export const processed = (j: JobSummary) => (j.counts.done ?? 0) + (j.counts.failed ?? 0);
export const remaining = (j: JobSummary) => (j.counts.pending ?? 0) + (j.counts.in_progress ?? 0);

export const thumbUrl = (videoId: string) => `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;

/** The runner's pause reason, as shown to people. */
export const pauseText = (r: string | null) => (r === 'Stopped by user' ? 'Paused by you' : (r ?? ''));
