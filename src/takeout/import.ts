// Import one Takeout history file into a job (PLAN §5 steps 1–3). Shared by `rr import` and the
// dashboard upload, so both count and dedupe the same way.

import { applyPlan } from '../planner/plan.js';
import { importItems, mustGetJob, sha256, updateJob, type Db, type ImportResult } from '../store/db.js';
import { parseTakeoutCsv } from './csv.js';
import { parseTakeout } from './parse.js';

export interface ImportWindow {
  since?: string | undefined;
  until?: string | undefined;
}

export interface FileImport extends ImportResult {
  filename: string;
  fileKind: string;
  /**
   * What the file holds (the dashboard's "What we found"): `watch`, `watch:music`, `search`,
   * `search:music`, `post`, each import skip reason, plus inFile / kept / invalid, and the
   * date range as `first` / `last`.
   */
  counts: Record<string, number | string>;
}

export class TakeoutFormatError extends Error {}

function decode(buf: Buffer, filename: string): unknown {
  const text = buf.toString('utf8').replace(/^﻿/, '');
  if (/^\s*</.test(text))
    throw new TakeoutFormatError(
      `${filename} is the HTML version of the export. Export again with the history format set to JSON.`,
    );
  try {
    return JSON.parse(text);
  } catch {
    throw new TakeoutFormatError(`${filename} is not valid JSON`);
  }
}

/** The files Rewind Relay reads, for error messages. */
const KNOWN = 'watch-history.json, search-history.json, subscriptions.csv or music library songs.csv';

/** Subscriptions or YouTube Music library CSV: no dates, so the window doesn't apply. */
function importCsv(db: Db, jobId: number, buf: Buffer, filename: string): FileImport {
  const parsed = parseTakeoutCsv(buf.toString('utf8'));
  if (!parsed) throw new TakeoutFormatError(`${filename} is not a file Rewind Relay knows. Expected ${KNOWN}.`);
  const k = parsed.kind === 'subscriptions' ? 'subscribe' : 'library_add';
  const counts: Record<string, number> = { invalid: parsed.invalid, kept: parsed.items.length, inFile: parsed.items.length, [k]: parsed.items.length };
  const r = importItems(db, jobId, { filename, sha256: sha256(buf), kind: parsed.kind }, parsed.items, counts);
  if (!r.duplicateFile) {
    const job = mustGetJob(db, jobId);
    applyPlan(db, jobId, job.settings);
    if (job.status === 'completed') updateJob(db, jobId, { status: 'ready' });
  }
  return { ...r, filename, fileKind: parsed.kind, counts };
}

/** Import any supported Takeout file, recognised by its content (not its name). */
export function importTakeoutFile(db: Db, jobId: number, buf: Buffer, filename: string, w: ImportWindow = {}): FileImport {
  const head = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (head && !/^[[{<]/.test(head)) return importCsv(db, jobId, buf, filename);
  let parsed;
  try {
    parsed = parseTakeout(decode(buf, filename));
  } catch (e) {
    if (e instanceof TakeoutFormatError) throw e;
    throw new TakeoutFormatError(`${filename}: ${(e as Error).message}`);
  }
  let items = parsed.items;
  if (w.since) items = items.filter((i) => i.sourceTime >= new Date(w.since!).toISOString());
  if (w.until) items = items.filter((i) => i.sourceTime < new Date(w.until!).toISOString());

  const counts: Record<string, number | string> = { invalid: parsed.invalid, kept: items.length, inFile: parsed.items.length };
  let first = '';
  let last = '';
  for (const i of items) {
    const k = i.importSkip ?? `${i.kind}${i.source === 'music' ? ':music' : ''}`;
    counts[k] = ((counts[k] as number | undefined) ?? 0) + 1;
    if (!first || i.sourceTime < first) first = i.sourceTime;
    if (!last || i.sourceTime > last) last = i.sourceTime;
  }
  if (first) Object.assign(counts, { first, last });

  // The window is part of the file's identity: a different window is a different import.
  const hash = sha256(Buffer.concat([buf, Buffer.from(`|${w.since ?? ''}|${w.until ?? ''}`)]));
  const r = importItems(db, jobId, { filename, sha256: hash, kind: parsed.fileKind }, items, counts as Record<string, number>);
  if (!r.duplicateFile) {
    const job = mustGetJob(db, jobId);
    applyPlan(db, jobId, job.settings);
    if (job.status === 'completed') updateJob(db, jobId, { status: 'ready' });
  }
  return { ...r, filename, fileKind: parsed.fileKind, counts };
}
