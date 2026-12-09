// Per-job settings: toggles + pacing (PLAN §4, §6.6). Stored as JSON on the job.

import { z } from 'zod';

export const Settings = z.object({
  videos: z.enum(['unique', 'all']).default('unique'),
  searches: z.enum(['unique', 'all']).default('unique'),
  // What to replay, by type. Turning a type off leaves what's done alone; turning it back on
  // later picks up where it left off. (Takeout doesn't mark Shorts: they're ordinary videos.)
  includeVideos: z.boolean().default(true),
  /** YouTube Music songs (watch entries under the "YouTube Music" header). */
  includeMusic: z.boolean().default(true),
  includeSearches: z.boolean().default(true),
  includeMusicSearches: z.boolean().default(true),
  includePosts: z.boolean().default(false),
  /** Subscribe to the channels in subscriptions.csv (PLAN §12). */
  includeSubscriptions: z.boolean().default(true),
  /** "Save to library" for the songs in music library songs.csv. */
  includeLibrary: z.boolean().default(true),
  /** Subscribe right after the replayed watch of the channel's Nth video. */
  subscribeAfterWatches: z.number().int().min(1).default(1),
  /** Put every subscription and library save at the start instead of placing them. */
  actionsAtStart: z.boolean().default(false),
  order: z.enum(['merged', 'separate']).default('merged'),
  /** Only replay history from this period (Import step's slider): dated items (watches,
   *  searches, posts) before rangeFrom or at/after rangeUntil are left out. ISO dates (UTC
   *  midnight); null = no limit on that side. */
  rangeFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  rangeUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),

  // Pacing. Defaults = the "fast" preset. Caps and breakEvery: 0 = no limit.
  delayMinSec: z.number().min(0).default(0),
  delayMaxSec: z.number().min(0).default(1),
  hourlyCap: z.number().int().min(0).default(300),
  dailyCap: z.number().int().min(0).default(6000),
  /** Local hours [start, end) when nothing runs, e.g. [1, 7]. Null = run around the clock. */
  quietHours: z.tuple([z.number().int().min(0).max(23), z.number().int().min(0).max(23)]).nullable().default(null),
  breakEvery: z.number().int().min(0).default(200),
  breakMinSec: z.number().min(0).default(180),
  breakMaxSec: z.number().min(0).default(480),
  /** Extra pause after a subscription or a library save. */
  actionDelaySec: z.number().min(0).default(0),
  /** Subscriptions per rolling hour; 0 = no limit. */
  subscribesPerHour: z.number().int().min(0).default(0),
  /** Library saves per rolling hour; 0 = no limit. */
  librarySavesPerHour: z.number().int().min(0).default(0),

  // Watch recipe (PLAN §6.2)
  introSec: z.number().min(0).default(4),
  leadSec: z.number().min(1).default(3),
  /** Seconds the player sits at the end before leaving (5 s and 1 s both gave full bars). */
  settleSec: z.number().min(0).default(1),
  /** Videos in YouTube's Music category keep no resume point: the quick recipe records the
   *  watch but YouTube shows a short (~10%) bar; 'full' plays them through for a full bar. */
  musicVideos: z.enum(['quick', 'full']).default('quick'),
  /** Where YouTube Music items (Takeout header "YouTube Music") replay. 'music' records them as
   *  YouTube Music activity, like the original; 'www' records them as YouTube watches. */
  musicSite: z.enum(['music', 'www']).default('music'),
  /** The seek's lead on music.youtube.com: some songs stall when seeking to the last 3 s. */
  musicLeadSec: z.number().min(1).default(6),
  /** Seconds of real listening on YouTube Music before the seek. Its History page only lists
   *  songs listened to for a while (M3 test: 30 s → 4 of 4 listed; 4 s → 5 of 11). My Activity
   *  records them either way. */
  musicIntroSec: z.number().min(0).default(30),

  // Safety
  /** Pause the job after this many failures in a row. */
  maxConsecutiveFailures: z.number().int().min(1).default(5),
  /** Re-check the signed-in identity every N items. */
  guardEvery: z.number().int().min(1).default(25),
  /** Open YouTube history every N items (and at the start of each run) and check that recent
   *  videos are there with a full bar. 0 = off. */
  spotCheckEvery: z.number().int().min(0).default(25),
  /** How many of the most recent unchecked videos to look for. */
  spotCheckSize: z.number().int().min(1).max(30).default(10),
  /** A history bar at least this full (%) counts as a full watch. */
  fullBarPct: z.number().min(1).max(100).default(90),
});
export type Settings = z.infer<typeof Settings>;

export const defaultSettings = (): Settings => Settings.parse({});

/** Pacing presets: starting points; every value can still be changed on its own. */
export const PACING_PRESETS = {
  cautious: { delayMinSec: 2, delayMaxSec: 6, hourlyCap: 200, dailyCap: 2500, breakEvery: 100, breakMinSec: 180, breakMaxSec: 480 },
  balanced: { delayMinSec: 1, delayMaxSec: 3, hourlyCap: 250, dailyCap: 4000, breakEvery: 100, breakMinSec: 180, breakMaxSec: 480 },
  fast: { delayMinSec: 0, delayMaxSec: 1, hourlyCap: 300, dailyCap: 6000, breakEvery: 200, breakMinSec: 180, breakMaxSec: 480 },
  unlimited: { delayMinSec: 0, delayMaxSec: 0, hourlyCap: 0, dailyCap: 0, breakEvery: 0, breakMinSec: 0, breakMaxSec: 0 },
} satisfies Record<string, Partial<Settings>>;
export type PacingPreset = keyof typeof PACING_PRESETS;

/** Settings that change which items are replayed (changing them re-plans). */
export const PLAN_KEYS = [
  'rangeFrom',
  'rangeUntil',
  'videos',
  'searches',
  'includeVideos',
  'includeMusic',
  'includeSearches',
  'includeMusicSearches',
  'includePosts',
  'includeSubscriptions',
  'includeLibrary',
  'subscribeAfterWatches',
  'actionsAtStart',
  'musicSite',
  'order',
] as const;

/** The Takeout data a rule needs (PLAN §12.5). `watch` / `search` = history of that kind;
 *  `watch:music` / `search:music` = YouTube Music items in it. Each listed requirement must be
 *  met; a nested list means "any of these". A rule whose data isn't there is shown dimmed and
 *  has no effect: the planner has nothing of that kind to replay or place by. */
export type Requirement = 'watch' | 'watch:music' | 'search' | 'search:music' | 'post' | 'subscriptions' | 'music_library';
export const RULE_REQUIRES: Partial<Record<keyof Settings, (Requirement | Requirement[])[]>> = {
  videos: ['watch'],
  includeVideos: ['watch'],
  includeMusic: ['watch:music'],
  musicSite: ['watch:music'],
  musicVideos: ['watch'],
  searches: ['search'],
  includeSearches: ['search'],
  includeMusicSearches: ['search:music'],
  includePosts: ['post'],
  includeSubscriptions: ['subscriptions'],
  includeLibrary: ['music_library'],
  subscribeAfterWatches: ['subscriptions', 'watch'],
  actionsAtStart: [['subscriptions', 'music_library']],
  actionDelaySec: [['subscriptions', 'music_library']],
  subscribesPerHour: ['subscriptions'],
  librarySavesPerHour: ['music_library'],
};

/** Parse `key=value` pairs from the command line into a settings patch. */
export function parseSettingArgs(args: string[]): Partial<Settings> {
  const shape = Settings.shape as Record<string, z.ZodType>;
  const patch: Record<string, unknown> = {};
  for (const a of args) {
    const m = a.match(/^([A-Za-z]+)=(.*)$/);
    if (!m) throw new Error(`expected key=value, got "${a}"`);
    const [, key, raw] = m as unknown as [string, string, string];
    if (key === 'preset') {
      const preset = PACING_PRESETS[raw as PacingPreset];
      if (!preset) throw new Error(`unknown preset "${raw}". Known: ${Object.keys(PACING_PRESETS).join(', ')}`);
      Object.assign(patch, preset);
      continue;
    }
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

/** Rules whose data is missing, given what the migration's files hold. */
export function unavailableRules(have: ReadonlySet<Requirement>): Partial<Record<keyof Settings, Requirement[]>> {
  const out: Partial<Record<keyof Settings, Requirement[]>> = {};
  for (const [key, reqs] of Object.entries(RULE_REQUIRES) as [keyof Settings, (Requirement | Requirement[])[]][]) {
    const missing = reqs.filter((r) => (Array.isArray(r) ? !r.some((x) => have.has(x)) : !have.has(r))).flat();
    if (missing.length) out[key] = missing;
  }
  return out;
}
