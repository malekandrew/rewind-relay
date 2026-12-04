// Takeout CSV files (PLAN §12.1): subscriptions and the YouTube Music library. Neither has dates,
// so every item is `inferred`: the planner places it on the timeline (§12.3).

import type { Item } from './parse.js';

export type CsvKind = 'subscriptions' | 'music_library';

/** RFC 4180: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
/** The time every undated item gets at import; the planner replaces it (time_basis inferred). */
export const UNDATED = '1970-01-01T00:00:00.000Z';

const norm = (h: string) => h.trim().toLowerCase();

/** Which Takeout CSV this is, from its header row (English export). */
export function csvKind(header: string[]): CsvKind | null {
  const h = header.map(norm);
  if (h[0] === 'channel id' && h.includes('channel title') && h.includes('channel url')) return 'subscriptions';
  if (h[0] === 'video id' && h.includes('song title')) return 'music_library';
  return null;
}

export interface CsvResult {
  kind: CsvKind;
  items: Item[];
  /** Rows without a valid channel / video ID. */
  invalid: number;
}

const base = {
  sourceTime: UNDATED,
  timeBasis: 'inferred' as const,
  query: null,
  postId: null,
  importSkip: null,
};

export function parseTakeoutCsv(text: string): CsvResult | null {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const header = rows[0];
  if (!header) return null;
  const kind = csvKind(header);
  if (!kind) return null;
  const h = header.map(norm);
  const col = (name: string) => h.indexOf(name);
  const items: Item[] = [];
  let invalid = 0;
  for (const r of rows.slice(1)) {
    if (kind === 'subscriptions') {
      // Real exports can carry stray spaces around the IDs.
      const id = (r[0] ?? '').trim();
      if (!CHANNEL_ID_RE.test(id)) {
        invalid++;
        continue;
      }
      const title = (r[col('channel title')] ?? '').trim() || null;
      items.push({ ...base, kind: 'subscribe', source: 'youtube', videoId: null, title, channel: title, channelId: id, dedupeKey: id });
    } else {
      const id = (r[0] ?? '').trim();
      if (!VIDEO_ID_RE.test(id)) {
        invalid++;
        continue;
      }
      const title = (r[col('song title')] ?? '').trim() || null;
      const artists = h
        .map((name, i) => (name.startsWith('artist name') ? (r[i] ?? '').trim() : ''))
        .filter(Boolean)
        .join(', ');
      items.push({ ...base, kind: 'library_add', source: 'music', videoId: id, title, channel: artists || null, channelId: null, dedupeKey: id });
    }
  }
  return { kind, items, invalid };
}
