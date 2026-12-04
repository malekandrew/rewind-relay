// Parse and classify Google Takeout YouTube history (PLAN §5, README → Input data).
// Classification goes by the URL shape, not the English title prefix, so exports in other
// languages work too.

import { z } from 'zod';
import { normalizeQuery, VIDEO_ID_RE } from '../engine/evidence.js';

export type Kind = 'watch' | 'search' | 'post' | 'other' | 'subscribe' | 'library_add';
export type Source = 'youtube' | 'music';

/** Reasons an item is skipped on import. Stored, never dropped (README → Decisions). */
export type ImportSkip = 'auto:ad' | 'auto:removed' | 'auto:ask_youtube' | 'auto:other';

export interface Item {
  kind: Kind;
  source: Source;
  /** ISO 8601, as in the export. */
  sourceTime: string;
  videoId: string | null;
  query: string | null;
  postId: string | null;
  title: string | null;
  channel: string | null;
  /** Watches: the channel's ID (UC…), from the history's channel link. Subscriptions: the
   *  channel to subscribe to. */
  channelId?: string | null;
  /** 'inferred' for undated actions (subscriptions, library saves): the planner places them. */
  timeBasis?: 'exact' | 'inferred';
  /** What makes two items "the same" for unique mode. */
  dedupeKey: string | null;
  importSkip: ImportSkip | null;
}

const RawEntry = z.object({
  header: z.string().optional(),
  title: z.string(),
  titleUrl: z.string().optional(),
  subtitles: z.array(z.object({ name: z.string().optional(), url: z.string().optional() })).optional(),
  details: z.array(z.object({ name: z.string().optional() })).optional(),
  time: z.string().refine((t) => !Number.isNaN(Date.parse(t)), 'bad time'),
});
type RawEntry = z.infer<typeof RawEntry>;

export interface ParseResult {
  items: Item[];
  /** Entries that didn't match the Takeout shape at all. */
  invalid: number;
  /** 'watch' or 'search', guessed from the content, for the imports table. */
  fileKind: 'watch' | 'search' | 'mixed' | 'empty';
}

function parseUrl(s: string | undefined): URL | null {
  if (!s) return null;
  try {
    return new URL(s);
  } catch {
    return null;
  }
}

/** Strip "Watched " / "Searched for " / "Viewed " (English only; other languages keep the title). */
function stripPrefix(title: string): string {
  return title.replace(/^(Watched|Searched for|Viewed)\s+/, '');
}

export function classify(e: RawEntry): Item {
  const source: Source = e.header === 'YouTube Music' ? 'music' : 'youtube';
  const url = parseUrl(e.titleUrl);
  const channel = e.subtitles?.[0]?.name ?? null;
  const channelId = parseUrl(e.subtitles?.[0]?.url)?.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})$/)?.[1] ?? null;
  const base = {
    source,
    sourceTime: new Date(e.time).toISOString(),
    videoId: null,
    query: null,
    postId: null,
    title: stripPrefix(e.title),
    channel,
    channelId,
    dedupeKey: null,
    importSkip: null,
  } satisfies Omit<Item, 'kind'>;

  const isAd = e.details?.some((d) => d.name === 'From Google Ads') ?? false;

  if (e.header === 'Ask YouTube') {
    return { ...base, kind: 'other', query: e.title, importSkip: 'auto:ask_youtube' };
  }

  if (url && /(^|\.)youtube\.com$/.test(url.hostname)) {
    // Watch: /watch?v=ID (www or music)
    if (url.pathname === '/watch') {
      const v = url.searchParams.get('v');
      const videoId = v && VIDEO_ID_RE.test(v) ? v : null;
      const item: Item = { ...base, kind: 'watch', videoId, dedupeKey: videoId };
      if (isAd) return { ...item, importSkip: 'auto:ad' };
      // Removed or private: the title is just the URL and there's no channel.
      const titleIsUrl = /^https?:\/\//.test(base.title ?? '');
      if (!videoId || (titleIsUrl && !channel)) return { ...item, title: titleIsUrl ? null : item.title, importSkip: 'auto:removed' };
      return item;
    }
    // Search: /results?search_query=...
    if (url.pathname === '/results' || url.pathname === '/search') {
      const q = url.searchParams.get('search_query') ?? url.searchParams.get('q') ?? base.title ?? '';
      const query = q.trim();
      const item: Item = { ...base, kind: 'search', query, title: null, dedupeKey: normalizeQuery(query) };
      if (isAd) return { ...item, importSkip: 'auto:ad' };
      if (!query) return { ...item, importSkip: 'auto:other' };
      return item;
    }
    // Community post: /post/ID
    const post = url.pathname.match(/^\/post\/([A-Za-z0-9_-]+)/);
    if (post) {
      return { ...base, kind: 'post', postId: post[1]!, dedupeKey: post[1]!, ...(isAd && { importSkip: 'auto:ad' as const }) };
    }
  }

  // "Used Shorts creation tools", "Answered a survey", "Visited …", ads elsewhere, etc.
  return { ...base, kind: 'other', importSkip: isAd ? 'auto:ad' : 'auto:other' };
}

export function parseTakeout(json: unknown): ParseResult {
  if (!Array.isArray(json)) throw new Error('not a Takeout history file: expected a JSON array');
  const items: Item[] = [];
  let invalid = 0;
  for (const raw of json) {
    const r = RawEntry.safeParse(raw);
    if (!r.success) {
      invalid++;
      continue;
    }
    items.push(classify(r.data));
  }
  // Ads in the search file link to videos, so only count items that will be replayed.
  const watches = items.filter((i) => i.kind === 'watch' && !i.importSkip).length;
  const searches = items.filter((i) => i.kind === 'search' && !i.importSkip).length;
  const fileKind = items.length === 0 ? 'empty' : searches === 0 ? 'watch' : watches === 0 ? 'search' : 'mixed';
  return { items, invalid, fileKind };
}
