// Migration dashboard (S-Run; on phones S-PhoneRun / S-PhonePaused).

import { useState } from 'react';
import { post, type EventRow, type Overview } from '../api';
import { Shell, Spinner, StatusBadge } from '../components/Shell';
import { day, dayTime, duration, entrySub, entryTitle, finishesAt, fmt, hhmm, monthYear, processed, remaining, thumbUrl } from '../format';
import { Icon } from '../icons';
import { Link, useAction, useInterval, useJob, usePush } from '../lib';

export function Dashboard({ id }: { id: number }) {
  const { data: j, error } = useJob(id);
  const [step, setStep] = useState<string | null>(null);
  usePush((p) => {
    if (p.jobId !== id) return;
    if (p.type === 'step') setStep(p.message);
    if (p.type === 'item') setStep(null);
  });
  if (error) return <Shell><div className="error-box">{error}</div></Shell>;
  if (!j) return <Shell><Spinner /></Shell>;
  return (
    <Shell job={j}>
      <Body j={j} step={step ?? j.live?.step ?? null} />
    </Shell>
  );
}

function Body({ j, step }: { j: Overview; step: string | null }) {
  const [run, busy] = useAction();
  const live = j.live;
  const running = j.status === 'running' && !!live;
  const autoPaused = j.status === 'paused' && j.pause_reason && j.pause_reason !== 'Stopped by user';
  const done = processed(j);
  const left = remaining(j);
  const planned = done + left;
  const pct = planned ? (done / planned) * 100 : 0;
  const engineSkipped = Object.entries(j.bySkipReason)
    .filter(([r]) => !r.startsWith('auto:') && r !== 'user')
    .reduce((n, [, c]) => n + c, 0);

  const control =
    live?.phase === 'pausing' ? (
      <button type="button" className="pill" disabled>
        <span className="spinner" style={{ width: 16, height: 16 }} />
        Pausing after this item
      </button>
    ) : running || live?.phase === 'starting' ? (
      <button type="button" className="pill" disabled={busy || live?.phase === 'starting'} onClick={() => run(() => post(`/api/jobs/${j.id}/pause`))}>
        <Icon name="pause" size={20} />
        Pause
      </button>
    ) : j.status === 'completed' ? null : !j.confirmed ? (
      <Link to={`/new/${j.id}/account`} className="pill primary">
        Finish setup
      </Link>
    ) : (
      <button type="button" className="pill primary" disabled={busy || left === 0} onClick={() => run(() => post(`/api/jobs/${j.id}/start`))}>
        <Icon name="play" size={20} />
        {j.status === 'ready' ? 'Start' : 'Resume'}
      </button>
    );

  return (
    <>
      <div className="row" style={{ gap: 12 }}>
        <h1 className="grow">Migration dashboard</h1>
        <span className="desk-only">
          <StatusBadge status={j.status} live={live} />
        </span>
        {control}
      </div>

      {autoPaused && <PausedCard j={j} />}
      {j.status === 'paused' && !autoPaused && (
        <div className="note-box">Paused by you. Resume picks up at the next item{j.next?.seq ? ` (#${fmt(j.next.seq)})` : ''}.</div>
      )}
      {j.status === 'completed' && (
        <div className="note-box">
          All items replayed. Check a few in <a href="https://www.youtube.com/feed/history" target="_blank" rel="noreferrer">your YouTube history</a> and{' '}
          <a href="https://myactivity.google.com/product/youtube" target="_blank" rel="noreferrer">My Activity</a>.
          {(j.counts.failed ?? 0) > 0 && (
            <>
              {' '}
              <Link to={`/m/${j.id}/entries?status=failed`}>{fmt(j.counts.failed)} failed</Link> can be retried.
            </>
          )}
        </div>
      )}

      <div className="cards">
        <NowReplaying j={j} step={step} running={running} />

        <section className="card" aria-label="Migration analytics">
          <h2>Migration analytics</h2>
          <div className="col" style={{ gap: 2 }}>
            <span className="small muted">Items replayed</span>
            <span className="num" style={{ fontSize: 36, lineHeight: '44px', fontWeight: 500 }}>
              {fmt(j.counts.done)}
            </span>
            <span className="small muted">
              <span className="ok-text">+{fmt(j.last24h)}</span> in last 24 hours
            </span>
          </div>
          <div className="progress" title={`${pct.toFixed(1)}%`}>
            <div style={{ width: `${pct}%` }} />
          </div>
          <div>
            <div className="kv">
              <span>Done</span>
              <span className="num">{fmt(j.counts.done)}</span>
            </div>
            <div className="kv">
              <span>Skipped while replaying</span>
              <span className="num">{fmt(engineSkipped)}</span>
            </div>
            <div className="kv">
              <span>Failed</span>
              <span className={`num ${j.counts.failed ? 'warn-text' : ''}`}>{fmt(j.counts.failed)}</span>
            </div>
            <div className="kv">
              <span>Remaining</span>
              <span className="num">{fmt(left)}</span>
            </div>
            <div className="kv">
              <span>Reached</span>
              <span>{j.reached ? `${monthYear(j.reached)} in your history` : '–'}</span>
            </div>
            <div className="kv">
              <span>{running ? 'Finishes' : 'Time left'}</span>
              <span>{left === 0 ? '–' : running ? finishesAt(j.estimateSec) : `~${duration(j.estimateSec)}`}</span>
            </div>
          </div>
          <Hourly hourly={j.hourly} />
          <Link to={`/m/${j.id}/entries`} className="link-caps">
            Go to entries
          </Link>
        </section>

        <div className="stack">
          <section className="card" aria-label="Health">
            <h2>Health</h2>
            <div>
              <Health ok={j.confirmed} text={j.identity?.email ? `Account: ${j.identity.email}` : j.confirmed ? 'Account confirmed' : 'Account not confirmed yet'} />
              <Health ok={!autoPaused} text={autoPaused ? `Paused: ${j.pause_reason}` : 'No bot check or sign-out'} />
              <Health
                ok={(j.counts.failed ?? 0) === 0 ? true : null}
                text={(j.counts.failed ?? 0) === 0 ? 'No failed items' : `${fmt(j.counts.failed)} failed item(s)`}
              />
              <Health ok={null} text={`Account re-checked every ${j.settings.guardEvery} items`} />
            </div>
          </section>
          <section className="card" aria-label="Recent activity">
            <h2>Recent activity</h2>
            <Activity events={j.recent} />
            <Link to={`/m/${j.id}/log`} className="link-caps">
              See all
            </Link>
          </section>
        </div>
      </div>
    </>
  );
}

function NowReplaying({ j, step, running }: { j: Overview; step: string | null; running: boolean }) {
  const [tick, setTick] = useState(0);
  const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
  useInterval(() => setTick((t) => t + 1), running && visible ? 3000 : null);
  const cur = running ? j.current : null;
  const item = cur ?? j.next;
  const [run, busy] = useAction();
  const skipping = step === 'Skipping';
  return (
    <section className="card" aria-label="Now replaying">
      <h2>{cur ? 'Now replaying' : 'Up next'}</h2>
      {running ? (
        <div className="screen">
          <img src={`/api/screenshot?t=${tick}`} alt="Live view of the server’s browser" />
          <span className="label">Live browser</span>
        </div>
      ) : item?.video_id ? (
        <div className="thumb" style={{ width: '100%', aspectRatio: '16 / 9' }}>
          <img src={thumbUrl(item.video_id)} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.display = 'none')} />
        </div>
      ) : null}
      {item ? (
        <>
          <div className="col" style={{ gap: 2 }}>
            <span className="ellipsis" style={{ fontSize: 15, fontWeight: 500 }}>
              {entryTitle(item)}
            </span>
            <span className="small muted ellipsis">
              {[
                entrySub(item),
                item.time_basis === 'inferred'
                  ? `placed at ${dayTime(item.source_time)} (no date in Takeout)`
                  : `first ${item.kind === 'search' ? 'searched' : 'watched'} ${dayTime(item.source_time)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <div>
            <div className="kv">
              <span>Item</span>
              <span className="num">
                #{fmt(item.seq)} of {fmt(j.total)}
              </span>
            </div>
            {cur && (
              <div className="kv">
                <span>Step</span>
                <span>{step ?? 'Starting'}</span>
              </div>
            )}
            {cur && j.next && (
              <div className="kv">
                <span>Next</span>
                <span className="ellipsis">{entryTitle(j.next)}</span>
              </div>
            )}
          </div>
        </>
      ) : (
        <span className="muted">{j.total ? 'Nothing left to replay.' : 'No items imported yet.'}</span>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Link to={`/m/${j.id}/browser`} className="pill">
          <Icon name="monitor" size={20} />
          Live browser
        </Link>
        {cur && (
          <button
            type="button"
            className="pill"
            disabled={busy || skipping}
            title="Stop this item now and mark it skipped. You can unskip it later on the Items page."
            onClick={() => void run(() => post(`/api/jobs/${j.id}/skip-current`, { entryId: cur.id }))}
          >
            {skipping ? 'Skipping…' : 'Skip this one'}
          </button>
        )}
      </div>
    </section>
  );
}

function Hourly({ hourly }: { hourly: number[] }) {
  const max = Math.max(1, ...hourly);
  const now = new Date().getHours();
  return (
    <div className="col" style={{ gap: 6 }}>
      <span className="small muted">Last 24 hours · items per hour</span>
      <div className="bars" role="img" aria-label={`Items per hour, last 24 hours: ${hourly.join(', ')}`}>
        {hourly.map((n, i) => {
          const h = (now - (hourly.length - 1 - i) + 24) % 24;
          return <span key={i} className={n ? '' : 'zero'} style={{ height: `${Math.max(3, (n / max) * 100)}%` }} title={`${String(h).padStart(2, '0')}:00 · ${n} items`} />;
        })}
      </div>
      <span className="xs muted">Gaps are breaks, caps, quiet hours or pauses.</span>
    </div>
  );
}

function Health({ ok, text }: { ok: boolean | null; text: string }) {
  return (
    <div className="kv plain">
      <span className="row" style={{ gap: 8, flexWrap: 'nowrap', minWidth: 0 }}>
        <Icon name={ok === true ? 'checkCircle' : ok === false ? 'errorCircle' : 'shield'} size={20} color={ok === true ? '#2BA640' : ok === false ? '#F9AB00' : '#AAAAAA'} />
        <span style={{ minWidth: 0 }}>{text}</span>
      </span>
    </div>
  );
}

export function Activity({ events }: { events: EventRow[] }) {
  if (!events.length) return <span className="muted small">Nothing yet.</span>;
  return (
    <div>
      {[...events].reverse().map((e) => (
        <div className="act" key={e.id}>
          <span className="t num">{hhmm(e.ts)}</span>
          <span className={e.level === 'error' ? 'warn-text' : e.level === 'warn' ? 'warn-text' : ''} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {e.message}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Why the engine paused itself, and how to fix it (S-PhonePaused). */
function PausedCard({ j }: { j: Overview }) {
  const [run, busy] = useAction();
  const r = j.pause_reason ?? '';
  const steps = /signed out/i.test(r)
    ? ['Open the live browser and sign back in to YouTube.', 'Rewind Relay checks it’s the same account when you resume.', `Resume. It picks up at #${fmt(j.next?.seq)}.`]
    : /wrong account/i.test(r)
      ? ['Open the live browser and switch to the account you confirmed (or confirm the new one there).', 'Resume.']
      : /bot check|sign-in wall|captcha/i.test(r)
        ? ['Open the live browser and solve the check, or sign in again.', 'Consider a slower pacing preset under Rules & pacing.', 'Resume.']
        : /failures in a row/i.test(r)
          ? ['Look at the failed items in Entries (the error is shown on each).', 'Open the live browser to see whether YouTube looks normal.', 'Retry the failed items, then resume.']
          : ['Open the live browser and check that YouTube works.', 'Resume.'];
  const last = j.recent.at(-1);
  return (
    <section className="card" aria-label="Why it paused" style={{ alignItems: 'center', textAlign: 'center', flex: 'none' }}>
      <span style={{ width: 56, height: 56, borderRadius: '50%', background: '#3A2E0C', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="warning" size={28} color="#FDD663" />
      </span>
      <h2 style={{ fontSize: 20 }}>{r}</h2>
      <p className="muted" style={{ margin: 0, maxWidth: 560 }}>
        {last ? `At ${hhmm(last.ts)} on ${day(last.ts)} the run` : 'The run'} stopped before the next item. Nothing was lost.
      </p>
      <div className="row" style={{ justifyContent: 'center' }}>
        {j.next?.seq && <span className="tag num">Stopped at #{fmt(j.next.seq)}</span>}
        {j.next && <span className="tag">{day(j.next.source_time)}</span>}
      </div>
      <div className="col" style={{ gap: 10, alignItems: 'stretch', width: '100%', maxWidth: 480, textAlign: 'left' }}>
        <h3 style={{ fontSize: 16 }}>To continue</h3>
        <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <Link to={`/m/${j.id}/browser`} className="pill primary big">
          <Icon name="monitor" size={20} />
          Open live browser
        </Link>
        <button type="button" className="pill big" disabled={busy} onClick={() => run(() => post(`/api/jobs/${j.id}/start`))}>
          <Icon name="play" size={20} />
          Resume (checks the account first)
        </button>
      </div>
    </section>
  );
}
