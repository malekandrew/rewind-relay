// Step 2 · Rules (S-Rules), also the migration's "Rules & pacing" page. Every change is saved
// right away; the preview on the right is the server's re-plan.

import { useEffect, useState } from 'react';
import { patch, type Overview, type ReplayType, type Settings } from '../api';
import { duration, fmt } from '../format';
import { useToast } from '../lib';

/** What to replay, in the order shown. Takeout doesn't mark Shorts, so they count as videos. */
const TYPES: { type: ReplayType; key: keyof Settings; label: string; hint: string }[] = [
  { type: 'videos', key: 'includeVideos', label: 'YouTube videos', hint: 'Includes Shorts and live streams (Takeout doesn’t tell them apart)' },
  { type: 'music', key: 'includeMusic', label: 'YouTube Music', hint: 'Songs played in YouTube Music' },
  { type: 'searches', key: 'includeSearches', label: 'YouTube searches', hint: 'Each search run again' },
  { type: 'music_searches', key: 'includeMusicSearches', label: 'YouTube Music searches', hint: 'Searches made in YouTube Music' },
  { type: 'posts', key: 'includePosts', label: 'Community posts', hint: '“Viewed …” entries, each post opened once' },
];

const PRESETS: { id: string; label: string; hint: string; match: Partial<Settings> }[] = [
  { id: 'cautious', label: 'Cautious', hint: '2–6 s · 200/h · 2,500/day', match: { delayMinSec: 2, delayMaxSec: 6, hourlyCap: 200, dailyCap: 2500, breakEvery: 100 } },
  { id: 'balanced', label: 'Balanced', hint: '1–3 s · 250/h · 4,000/day', match: { delayMinSec: 1, delayMaxSec: 3, hourlyCap: 250, dailyCap: 4000, breakEvery: 100 } },
  { id: 'fast', label: 'Fast', hint: '0–1 s · 300/h · 6,000/day', match: { delayMinSec: 0, delayMaxSec: 1, hourlyCap: 300, dailyCap: 6000, breakEvery: 200 } },
  { id: 'unlimited', label: 'Unlimited', hint: 'no pauses, caps or breaks', match: { delayMinSec: 0, delayMaxSec: 0, hourlyCap: 0, dailyCap: 0, breakEvery: 0 } },
];

export function RulesForm({ job, onChanged, inDialog }: { job: Overview; onChanged: (o: Overview) => void; inDialog?: boolean }) {
  const toast = useToast();
  const s = job.settings;
  const save = async (settings: Partial<Settings> | null, preset?: string) => {
    try {
      onChanged(await patch<Overview>(`/api/jobs/${job.id}`, preset ? { preset } : { settings }));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const activePreset = PRESETS.find((p) => Object.entries(p.match).every(([k, v]) => s[k as keyof Settings] === v))?.id;

  const radio = <K extends keyof Settings>(key: K, value: Settings[K], label: string, hint?: string) => (
    <label className="rd">
      <input type="radio" name={key} checked={s[key] === value} onChange={() => save({ [key]: value })} />
      <span className="col">
        <span>{label}</span>
        {hint && <span className="small muted">{hint}</span>}
      </span>
    </label>
  );
  const typeRow = ({ type, key, label, hint }: (typeof TYPES)[number]) => {
    const c = job.types[type];
    const on = s[key] as boolean;
    const total = c.done + c.left + c.failed;
    const has = total + c.off > 0;
    return (
      <label className="rd" key={type} style={has ? undefined : { opacity: 0.55 }}>
        <input type="checkbox" checked={on} onChange={(e) => save({ [key]: e.target.checked })} />
        <span className="col" style={{ minWidth: 0 }}>
          <span>{label}</span>
          <span className="small muted">{hint}</span>
        </span>
        <span className="cnt col small">
          {!has ? (
            <span className="muted">None in your files</span>
          ) : on ? (
            <>
              <span className="num">{fmt(c.left)} to replay</span>
              {(c.done > 0 || c.failed > 0) && (
                <span className="xs muted num">
                  {fmt(c.done)} done{c.failed ? ` · ${fmt(c.failed)} failed` : ''}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="muted num">Off · {fmt(c.off)} waiting</span>
              {c.done > 0 && <span className="xs muted num">{fmt(c.done)} done</span>}
            </>
          )}
        </span>
      </label>
    );
  };

  return (
    <div className={inDialog ? 'dialog-body' : 'cards'} style={inDialog ? undefined : { alignItems: 'flex-start' }}>
      <div className="dialog-main" style={inDialog ? undefined : { flex: '999 1 460px' }}>
        <div className="col" style={{ gap: 4 }}>
          <h2 style={{ fontSize: 22, lineHeight: '28px' }}>Replay rules</h2>
          <span className="muted">Choose what gets replayed and in what order. You can change this later, even mid-run.</span>
        </div>
        <fieldset className="box">
          <legend>What to replay</legend>
          <div className="types">{TYPES.map(typeRow)}</div>
          <span className="xs muted">
            Do some types now and the rest later: turning a type off keeps what’s already replayed, and turning it back on
            continues where it left off.
          </span>
        </fieldset>
        <fieldset className="box">
          <legend>Repeat watches</legend>
          {radio('videos', 'unique', 'Unique', 'Each video once, where you last watched it')}
          {radio('videos', 'all', 'All', 'Every watch, including rewatches')}
        </fieldset>
        <fieldset className="box">
          <legend>YouTube Music items</legend>
          {radio('musicSite', 'music', 'On YouTube Music', 'About 40 s each. Recorded as YouTube Music activity, like the original, and listed in YouTube Music’s history')}
          {radio('musicSite', 'www', 'On YouTube', 'Recorded as ordinary YouTube watches (“Songs on YouTube” below applies)')}
          <span className="xs muted">
            Each song plays for {s.musicIntroSec} s, then skips to its last seconds and plays out (YouTube Music only lists songs in
            its history after a real listen). Videos YouTube Music won’t play, like non-music videos, replay on YouTube instead.
          </span>
        </fieldset>
        <fieldset className="box">
          <legend>Songs on YouTube</legend>
          <label className="rd">
            <input type="checkbox" checked={s.musicVideos === 'full'} onChange={(e) => save({ musicVideos: e.target.checked ? 'full' : 'quick' })} />
            <span className="col">
              <span>Play songs in full (mark them fully watched)</span>
              <span className="small muted">
                {s.musicVideos === 'full'
                  ? 'Each song plays to the end and gets a full red bar. Takes each song’s own length (usually 3–4 min).'
                  : 'Off: songs are recorded in your history, but YouTube marks them only ~10% watched (a short red bar). About 13 s each.'}
              </span>
            </span>
          </label>
          <span className="xs muted">
            YouTube saves no position for songs, so skipping to the end doesn’t fill their bar; only playing them through does.
            Songs in YouTube’s Music category play through right away; any other video whose bar comes out short in the history
            check is replayed in full. Doesn’t apply to items replayed on YouTube Music, which shows no bars.
          </span>
        </fieldset>
        <fieldset className="box">
          <legend>Repeat searches</legend>
          {radio('searches', 'unique', 'Unique', 'Ignores case and spacing, keeps the latest one')}
          {radio('searches', 'all', 'All')}
        </fieldset>

        <fieldset className="box">
          <legend>Order</legend>
          {radio('order', 'merged', 'One timeline', 'Watches and searches interleaved, oldest first')}
          {radio('order', 'separate', 'Separate passes', 'All watches first, then posts, then searches; each oldest first')}
        </fieldset>

        <div className="col" style={{ gap: 10 }}>
          <span style={{ fontSize: 15, fontWeight: 500 }}>Pacing</span>
          <div className="row">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" className={`chip ${activePreset === p.id ? 'on' : ''}`} title={p.hint} onClick={() => save(null, p.id)}>
                {p.label}
              </button>
            ))}
            {!activePreset && <span className="small muted">Custom</span>}
          </div>
          <div className="row" style={{ gap: 12, alignItems: 'stretch' }}>
            <RangeField label="Pause between items (s)" a={s.delayMinSec} b={s.delayMaxSec} onSave={(a, b) => save({ delayMinSec: a, delayMaxSec: b })} />
            <NumField label="Max per hour (0 = no limit)" value={s.hourlyCap} int onSave={(v) => save({ hourlyCap: v })} />
            <NumField label="Max per day (0 = no limit)" value={s.dailyCap} int onSave={(v) => save({ dailyCap: v })} />
          </div>
          <div className="row" style={{ gap: 12, alignItems: 'stretch' }}>
            <NumField label="Break every N items (0 = none)" value={s.breakEvery} int onSave={(v) => save({ breakEvery: v })} />
            <RangeField
              label="Break length (min)"
              a={s.breakMinSec / 60}
              b={s.breakMaxSec / 60}
              onSave={(a, b) => save({ breakMinSec: Math.round(a * 60), breakMaxSec: Math.round(b * 60) })}
            />
            <QuietHours value={s.quietHours} onSave={(v) => save({ quietHours: v })} />
          </div>
          <details>
            <summary className="small muted" style={{ cursor: 'pointer' }}>
              Advanced: watch recipe and safety
            </summary>
            <div className="row" style={{ gap: 12, marginTop: 12, alignItems: 'stretch' }}>
              <NumField label="Play the first (s)" value={s.introSec} onSave={(v) => save({ introSec: v })} />
              <NumField label="Then seek to the last (s)" value={s.leadSec} min={1} onSave={(v) => save({ leadSec: v })} />
              <NumField label="Stay at the end (s)" value={s.settleSec} onSave={(v) => save({ settleSec: v })} />
            </div>
            <div className="row" style={{ gap: 12, marginTop: 12, alignItems: 'stretch' }}>
              <NumField label="YouTube Music: listen first (s)" value={s.musicIntroSec} onSave={(v) => save({ musicIntroSec: v })} />
              <NumField label="YouTube Music: then seek to the last (s)" value={s.musicLeadSec} min={1} onSave={(v) => save({ musicLeadSec: v })} />
            </div>
            <div className="row" style={{ gap: 12, marginTop: 12, alignItems: 'stretch' }}>
              <NumField label="Pause after N failures in a row" value={s.maxConsecutiveFailures} int min={1} onSave={(v) => save({ maxConsecutiveFailures: v })} />
              <NumField label="Re-check the account every N items" value={s.guardEvery} int min={1} onSave={(v) => save({ guardEvery: v })} />
            </div>
            <div className="row" style={{ gap: 12, marginTop: 12, alignItems: 'stretch' }}>
              <NumField label="Check YouTube history every N items (0 = off)" value={s.spotCheckEvery} int onSave={(v) => save({ spotCheckEvery: v })} />
              <NumField label="Videos to look for each time" value={s.spotCheckSize} int min={1} onSave={(v) => save({ spotCheckSize: v })} />
              <NumField label="Full bar at (%)" value={s.fullBarPct} min={1} onSave={(v) => save({ fullBarPct: v })} />
            </div>
            <p className="xs muted">
              The defaults are what gave full history bars in testing. Shorter values are faster but may leave partial bars,
              which then show up as failed. The history check opens your YouTube history to confirm recent videos are there with
              a full bar: a missing or short one is replayed once more, and the run pauses if most are missing or history is
              paused.
            </p>
          </details>
        </div>
      </div>
      <Preview job={job} />
    </div>
  );
}

function Preview({ job }: { job: Overview }) {
  const t = job.types;
  const inPlan = (k: ReplayType) => t[k].left + t[k].done + t[k].failed;
  const total = TYPES.reduce((n, x) => n + inPlan(x.type), 0);
  const r = job.bySkipReason;
  const dups = r['auto:duplicate'] ?? 0;
  const off = TYPES.reduce((n, x) => n + (job.settings[x.key] ? 0 : t[x.type].off), 0);
  const imp = (r['auto:ad'] ?? 0) + (r['auto:removed'] ?? 0) + (r['auto:other'] ?? 0) + (r['auto:ask_youtube'] ?? 0);
  const mine = r.user ?? 0;
  const s = job.settings;
  const capped = job.estimateSec > job.estimateNonstopSec + 60;
  return (
    <aside className="dialog-side sticky-side" aria-label="Plan preview" style={{ padding: '16px 18px 18px' }}>
      <div className="preview-big">
        <span className="xs muted">Items to replay</span>
        <span className="num" style={{ fontSize: 40, lineHeight: '48px', fontWeight: 500 }}>
          {fmt(total)}
        </span>
        <div style={{ height: 4, background: '#3E3E3E', marginTop: 8 }}>
          <div style={{ width: `${total ? Math.round(((job.counts.done ?? 0) / total) * 100) : 0}%`, height: 4, background: '#FF0033' }} />
        </div>
      </div>
      <div>
        {TYPES.map((x, i) => (
          <div className="li" key={x.type} style={{ ...(i === 0 && { borderTop: 0 }), ...(!job.settings[x.key] && { color: 'var(--text-3)' }) }}>
            <span>{x.label}</span>
            <span className="num">{job.settings[x.key] ? fmt(inPlan(x.type)) : 'off'}</span>
          </div>
        ))}
      </div>
      <div className="col" style={{ gap: 2 }}>
        <span className="xs muted">Estimated time {job.counts.done ? 'left' : ''}</span>
        <span>
          <span className="num" style={{ fontSize: 16 }}>
            {duration(job.estimateNonstopSec)}
          </span>{' '}
          <span className="muted">non-stop</span>
        </span>
        {capped && (
          <span>
            <span className="num" style={{ fontSize: 16 }}>
              {duration(job.estimateSec)}
            </span>{' '}
            <span className="muted">with your caps{s.quietHours ? ' and quiet hours' : ''}</span>
          </span>
        )}
      </div>
      <div className="col small muted" style={{ gap: 2 }}>
        <span className="xs">Not replayed</span>
        <span>
          Older repeats <span className="num" style={{ color: '#fff' }}>{fmt(dups)}</span>
        </span>
        <span>
          Turned off <span className="num" style={{ color: '#fff' }}>{fmt(off)}</span>
        </span>
        <span>
          Ads, removed, other <span className="num" style={{ color: '#fff' }}>{fmt(imp)}</span>
        </span>
        {mine > 0 && (
          <span>
            Skipped by you <span className="num" style={{ color: '#fff' }}>{fmt(mine)}</span>
          </span>
        )}
      </div>
      <span className="xs muted">Assumes no ads (YouTube Premium); ads add time to the videos that have them.</span>
    </aside>
  );
}

function useDraft(v: string) {
  const [d, setD] = useState(v);
  useEffect(() => setD(v), [v]);
  return [d, setD] as const;
}

const num = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(',', '.')));

export function NumField({ label, value, onSave, int, min = 0 }: { label: string; value: number; onSave: (v: number) => void; int?: boolean; min?: number }) {
  const [d, setD] = useDraft(String(value));
  const commit = () => {
    const n = num(d);
    if (!Number.isFinite(n) || n < min || (int && !Number.isInteger(n))) return setD(String(value));
    if (n !== value) onSave(n);
  };
  const id = label.replace(/\W+/g, '-');
  return (
    <div className="fld">
      <label htmlFor={id}>{label}</label>
      <input id={id} inputMode={int ? 'numeric' : 'decimal'} value={d} onChange={(e) => setD(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </div>
  );
}

function RangeField({ label, a, b, onSave }: { label: string; a: number; b: number; onSave: (a: number, b: number) => void }) {
  const [da, setA] = useDraft(String(+a.toFixed(2)));
  const [db, setB] = useDraft(String(+b.toFixed(2)));
  const commit = () => {
    const x = num(da);
    const y = num(db);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      setA(String(a));
      setB(String(b));
      return;
    }
    const [lo, hi] = x <= y ? [x, y] : [y, x];
    if (lo !== a || hi !== b) onSave(lo, hi);
  };
  const id = label.replace(/\W+/g, '-');
  return (
    <div className="fld">
      <span className="lbl" id={id}>
        {label}
      </span>
      <div className="pair" role="group" aria-labelledby={id}>
        <input aria-label="from" inputMode="decimal" value={da} onChange={(e) => setA(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
        <span className="muted">–</span>
        <input aria-label="to" inputMode="decimal" value={db} onChange={(e) => setB(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
      </div>
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** Quiet hours [start, end): nothing runs then. */
export function QuietHours({ value, onSave }: { value: [number, number] | null; onSave: (v: [number, number] | null) => void }) {
  return (
    <div className="fld">
      <span className="lbl">Quiet hours (server time)</span>
      <div className="pair">
        <select aria-label="Quiet from" value={value ? value[0] : ''} onChange={(e) => onSave(e.target.value === '' ? null : [Number(e.target.value), value?.[1] ?? 7])}>
          <option value="">Off</option>
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {hh(h)}
            </option>
          ))}
        </select>
        {value && (
          <>
            <span className="muted">–</span>
            <select aria-label="Quiet until" value={value[1]} onChange={(e) => onSave([value[0], Number(e.target.value)])}>
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hh(h)}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
    </div>
  );
}
