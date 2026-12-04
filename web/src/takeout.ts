// The Takeout files Rewind Relay reads (PLAN §12.1, §12.5): for the Export guide, the Import
// checklist and the "Needs … " notes on rules whose file isn't there.

import type { ImportRow, Requirement } from './api';

export type FileKey = 'watch' | 'search' | 'subscriptions' | 'music_library';

export interface TakeoutFile {
  key: FileKey;
  file: string;
  /** Where it is inside the Takeout zip (English export). */
  path: string;
  /** The option to tick under "All YouTube data included". */
  option: string;
  what: string;
  required: boolean;
}

export const FILES: TakeoutFile[] = [
  {
    key: 'watch',
    file: 'watch-history.json',
    path: 'Takeout/YouTube and YouTube Music/history/watch-history.json',
    option: 'history',
    what: 'videos and songs you watched, with dates',
    required: true,
  },
  {
    key: 'search',
    file: 'search-history.json',
    path: 'Takeout/YouTube and YouTube Music/history/search-history.json',
    option: 'history',
    what: 'your searches, with dates',
    required: true,
  },
  {
    key: 'subscriptions',
    file: 'subscriptions.csv',
    path: 'Takeout/YouTube and YouTube Music/subscriptions/subscriptions.csv',
    option: 'subscriptions',
    what: 'channels you’re subscribed to',
    required: false,
  },
  {
    key: 'music_library',
    file: 'music library songs.csv',
    path: 'Takeout/YouTube and YouTube Music/music (library and uploads)/music library songs.csv',
    option: 'music (library and uploads)',
    what: 'songs saved to your YouTube Music library',
    required: false,
  },
];

/** The file that brings a kind of data. */
export const FILE_FOR: Record<Requirement, FileKey> = {
  watch: 'watch',
  'watch:music': 'watch',
  post: 'watch',
  search: 'search',
  'search:music': 'search',
  subscriptions: 'subscriptions',
  music_library: 'music_library',
};

/** Which files a migration has, from its imports (a "mixed" history file counts as both). */
export function filesPresent(imports: ImportRow[]): Set<FileKey> {
  const have = new Set<FileKey>();
  for (const i of imports) {
    if (i.kind === 'watch' || i.kind === 'mixed') have.add('watch');
    if (i.kind === 'search' || i.kind === 'mixed') have.add('search');
    if (i.kind === 'subscriptions') have.add('subscriptions');
    if (i.kind === 'music_library') have.add('music_library');
  }
  return have;
}

/** What's missing for a rule, as a short line: "Needs subscriptions.csv (Takeout → subscriptions)".
 *  When the file is there but holds nothing of that kind, says so instead. */
export function missingNote(missing: Requirement[], have: Set<FileKey>): string {
  const parts: string[] = [];
  for (const r of missing) {
    const f = FILES.find((x) => x.key === FILE_FOR[r])!;
    if (have.has(f.key)) {
      const what =
        r === 'watch:music' ? 'no YouTube Music items' : r === 'search:music' ? 'no YouTube Music searches' : r === 'post' ? 'no community posts' : 'nothing of this kind';
      parts.push(`${f.file} has ${what}`);
    } else parts.push(`Needs ${f.file} (Takeout → ${f.option})`);
  }
  return [...new Set(parts)].join(' · ');
}

/** Recognise a CSV by its first line, like the server does (src/takeout/csv.ts). */
export function csvKindOf(firstLine: string): 'subscriptions' | 'music_library' | null {
  const h = firstLine.replace(/^﻿/, '').split(',').map((x) => x.trim().toLowerCase());
  if (h[0] === 'channel id' && h.includes('channel title') && h.includes('channel url')) return 'subscriptions';
  if (h[0] === 'video id' && h.includes('song title')) return 'music_library';
  return null;
}
