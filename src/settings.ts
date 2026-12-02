// Per-job settings: toggles + pacing (PLAN §4, §6.6). Stored as JSON on the job.

import { z } from 'zod';

export const Settings = z.object({
  videos: z.enum(['unique', 'all']).default('unique'),
  searches: z.enum(['unique', 'all']).default('unique'),
  includeMusic: z.boolean().default(true),
  includePosts: z.boolean().default(false),
  order: z.enum(['merged', 'separate']).default('merged'),

  // Pacing
  delayMinSec: z.number().min(0).default(2),
  delayMaxSec: z.number().min(0).default(6),
  hourlyCap: z.number().int().min(1).default(200),
  dailyCap: z.number().int().min(1).default(2500),
  /** Local hours [start, end) when nothing runs, e.g. [1, 7]. Null = run around the clock. */
  quietHours: z.tuple([z.number().int().min(0).max(23), z.number().int().min(0).max(23)]).nullable().default(null),
  breakEvery: z.number().int().min(0).default(100),
  breakMinSec: z.number().min(0).default(180),
  breakMaxSec: z.number().min(0).default(480),

  // Watch recipe (PLAN §6.2)
  introSec: z.number().min(0).default(4),
  leadSec: z.number().min(1).default(3),
  /** Seconds the player sits at the end before leaving (5 s and 1 s both gave full bars). */
  settleSec: z.number().min(0).default(1),

  // Safety
  /** Pause the job after this many failures in a row. */
  maxConsecutiveFailures: z.number().int().min(1).default(5),
  /** Re-check the signed-in identity every N items. */
  guardEvery: z.number().int().min(1).default(25),
});
export type Settings = z.infer<typeof Settings>;

export const defaultSettings = (): Settings => Settings.parse({});

/** Settings that change which items are replayed (changing them re-plans). */
export const PLAN_KEYS = ['videos', 'searches', 'includeMusic', 'includePosts', 'order'] as const;

/** Parse `key=value` pairs from the command line into a settings patch. */
export function parseSettingArgs(args: string[]): Partial<Settings> {
  const shape = Settings.shape as Record<string, z.ZodType>;
  const patch: Record<string, unknown> = {};
  for (const a of args) {
    const m = a.match(/^([A-Za-z]+)=(.*)$/);
    if (!m) throw new Error(`expected key=value, got "${a}"`);
    const [, key, raw] = m as unknown as [string, string, string];
    if (!(key in shape)) throw new Error(`unknown setting "${key}". Known: ${Object.keys(shape).join(', ')}`);
    let v: unknown = raw;
    if (raw === 'true' || raw === 'false') v = raw === 'true';
    else if (raw === 'null') v = null;
    else if (/^-?\d+(\.\d+)?$/.test(raw)) v = Number(raw);
    else if (/^\d+-\d+$/.test(raw)) v = raw.split('-').map(Number);
    patch[key] = v;
  }
  return patch as Partial<Settings>;
}
