// Single-runner lock (PLAN §8: one job at a time), so `rr run` and the service never drive the
// same Chrome at once. A pid file next to the database; a stale one (dead pid) is taken over.

import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const lockPath = (dbPath: string) => join(dirname(dbPath), 'rr-run.lock');

/** The pid holding the lock, if that process is alive (and isn't us). */
export function lockHolder(dbPath: string): number | null {
  const lock = lockPath(dbPath);
  if (!existsSync(lock)) return null;
  const pid = Number(readFileSync(lock, 'utf8'));
  if (!pid || pid === process.pid) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null; // stale
  }
}

/** Take the lock or throw. Returns the release function. */
export function acquireLock(dbPath: string, who = 'rr run'): () => void {
  const pid = lockHolder(dbPath);
  if (pid) throw new Error(`another runner is active (pid ${pid}); stop it before starting ${who}`);
  const lock = lockPath(dbPath);
  writeFileSync(lock, String(process.pid));
  return () => {
    try {
      if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock);
    } catch {
      /* already gone */
    }
  };
}
