// Import step: which period of the history to replay. A two-handle slider over every month from
// the oldest item in the files to this month, with the history drawn above it, and shortcuts
// (last 6 months, last year, ...). Saved as the job's rangeFrom / rangeUntil settings: the
// planner leaves dated items outside the period out ("Outside the chosen period").

import { useEffect, useMemo, useRef, useState } from 'react';
import { get, patch, type Overview } from '../api';
import { fmt } from '../format';
import { useToast } from '../lib';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const nextMonth = (m: string) => {
  const y = Number(m.slice(0, 4));
  const mo = Number(m.slice(5, 7));
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};
const thisMonth = () => new Date().toISOString().slice(0, 7);

const PRESETS: { label: string; months: number | null }[] = [
  { label: 'Everything', months: null },
  { label: 'Last 5 years', months: 60 },
  { label: 'Last 2 years', months: 24 },
  { label: 'Last year', months: 12 },
  { label: 'Last 6 months', months: 6 },
  { label: 'Last 3 months', months: 3 },
  { label: 'Last month', months: 1 },
];

export function PeriodSlider({ job, onChanged }: { job: Overview; onChanged: (o: Overview) => void }) {
  const toast = useToast();
  const [counts, setCounts] = useState<{ month: string; n: number }[] | null>(null);
  const importsKey = job.imports.map((i) => i.id).join(',');
  useEffect(() => {
    let live = true;
    get<{ months: { month: string; n: number }[] }>(`/api/jobs/${job.id}/months`)
      .then((r) => live && setCounts(r.months))
      .catch(() => live && setCounts([]));
    return () => {
      live = false;
    };
  }, [job.id, importsKey]);

  // Every month from the oldest item to this month.
  const months = useMemo(() => {
    if (!counts?.length) return [];
    const out: string[] = [];
    const end = thisMonth() > counts.at(-1)!.month ? thisMonth() : counts.at(-1)!.month;
    for (let m = counts[0]!.month; m <= end; m = nextMonth(m)) out.push(m);
    return out;
  }, [counts]);
  const byMonth = useMemo(() => new Map((counts ?? []).map((c) => [c.month, c.n])), [counts]);
  const last = months.length - 1;

  // The handles: indexes into `months`, both included.
  const fromSetting = () => {
    const f = job.settings.rangeFrom ? months.indexOf(job.settings.rangeFrom.slice(0, 7)) : 0;
    const u = job.settings.rangeUntil ? months.indexOf(job.settings.rangeUntil.slice(0, 7)) - 1 : last;
    return [Math.max(0, f), u < 0 ? last : Math.min(last, Math.max(u, 0))] as const;
  };
  const [loState, setLo] = useState(0);
  const [hiState, setHi] = useState(Number.MAX_SAFE_INTEGER);
  const dirty = useRef(false);
  useEffect(() => {
    if (dirty.current || !months.length) return;
    const [f, u] = fromSetting();
    setLo(f);
    setHi(u);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [months.length, job.settings.rangeFrom, job.settings.rangeUntil]);

  // Save a moment after the handles stop moving (the planner re-plans on every save).
  const timer = useRef<number | undefined>(undefined);
  const save = (f: number, u: number) => {
    dirty.current = true;
    setLo(f);
    setHi(u);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      const settings = {
        rangeFrom: f > 0 ? `${months[f]}-01` : null,
        rangeUntil: u < last ? `${nextMonth(months[u]!)}-01` : null,
      };
      try {
        onChanged(await patch<Overview>(`/api/jobs/${job.id}`, { settings }));
      } catch (e) {
        toast((e as Error).message);
      } finally {
        dirty.current = false;
      }
    }, 350);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (!months.length) return null;
  // Before the effect above has placed the handles (or after the months changed): keep them on the track.
  const lo = Math.min(Math.max(0, loState), last);
  const hi = Math.min(Math.max(lo, hiState), last);
  const total = (counts ?? []).reduce((n, c) => n + c.n, 0);
  const inRange = months.slice(lo, hi + 1).reduce((n, m) => n + (byMonth.get(m) ?? 0), 0);
  const peak = Math.max(1, ...(counts ?? []).map((c) => c.n));
  const pct = (i: number) => (last ? (i / last) * 100 : 0);
  const years = months.map((m, i) => [m, i] as const).filter(([m], i) => i > 0 && m.endsWith('-01'));
  const yearStep = Math.max(1, Math.ceil(years.length / 8));
  const presetOn = (p: (typeof PRESETS)[number]) => (p.months === null ? lo === 0 && hi === last : hi === last && lo === Math.max(0, last - p.months + 1));

  return (
    <section className="period" aria-label="Period to replay">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ fontSize: 16, margin: 0 }}>Period to replay</h3>
        <span className="small">
          <span className="num">{label(months[lo]!)}</span> – <span className="num">{hi === last ? 'now' : label(months[hi]!)}</span>
          <span className="muted">
            {' '}
            · <span className="num">{fmt(inRange)}</span> of <span className="num">{fmt(total)}</span> items
          </span>
        </span>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {PRESETS.filter((p) => p.months === null || p.months <= last).map((p) => (
          <button
            key={p.label}
            type="button"
            className={`chip ${presetOn(p) ? 'on' : ''}`}
            onClick={() => save(p.months === null ? 0 : Math.max(0, last - p.months + 1), last)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="period-track-wrap">
        <div className="period-hist" aria-hidden>
          {months.map((m, i) => (
            <span
              key={m}
              className={i >= lo && i <= hi ? 'in' : ''}
              style={{ height: `${byMonth.get(m) ? Math.max(6, Math.sqrt((byMonth.get(m) ?? 0) / peak) * 100) : 0}%` }}
              title={`${label(m)}: ${fmt(byMonth.get(m) ?? 0)}`}
            />
          ))}
        </div>
        <div className="period-track">
          <div className="period-fill" style={{ left: `calc(9px + (100% - 18px) * ${pct(lo) / 100})`, width: `calc((100% - 18px) * ${(pct(hi) - pct(lo)) / 100})` }} />
          <input
            type="range"
            min={0}
            max={last}
            step={1}
            value={lo}
            aria-label="From"
            aria-valuetext={label(months[lo]!)}
            onChange={(e) => save(Math.min(Number(e.target.value), hi), hi)}
            style={{ zIndex: lo > last - 2 ? 3 : 2 }}
          />
          <input
            type="range"
            min={0}
            max={last}
            step={1}
            value={hi}
            aria-label="Until"
            aria-valuetext={hi === last ? 'now' : label(months[hi]!)}
            onChange={(e) => save(lo, Math.max(Number(e.target.value), lo))}
          />
        </div>
        <div className="period-years" aria-hidden>
          {years
            .filter((_, k) => k % yearStep === 0)
            .map(([m, i]) => (
              <span key={m} style={{ left: `${pct(i)}%` }}>
                {m.slice(0, 4)}
              </span>
            ))}
        </div>
      </div>
      <span className="xs muted">
        Drag the two handles, one month at a time. Items outside the period aren’t replayed.
      </span>
    </section>
  );
}
