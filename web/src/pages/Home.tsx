// Migrations home (S-Main), System, and the sign-in screen.

import { useEffect, useState } from 'react';
import { get, post, put, type JobSummary, type NotifyConfig, type SystemInfo } from '../api';
import { Shell, Spinner, StatusBadge } from '../components/Shell';
import { day, duration, finishesAt, fmt, letter, letterColor, monthYear, pauseText, processed, remaining } from '../format';
import { Icon, LogoMark } from '../icons';
import { Link, useAction, useLive } from '../lib';

export function Home() {
  const { data } = useLive<{ jobs: JobSummary[] }>('/api/jobs', () => true, 2000);
  const jobs = data?.jobs ?? [];
  const order = (j: JobSummary) => ({ running: 0, paused: 1, ready: 2, draft: 3, completed: 4 })[j.status];
  return (
    <Shell>
      <h1>Migrations</h1>
      <div className="cards">
        {!data && <Spinner />}
        {data && jobs.length === 0 && (
          <section className="card">
            <h2>No migrations yet</h2>
            <p className="muted" style={{ margin: 0 }}>
              Start with your Google Takeout files: <span className="num">watch-history.json</span> and{' '}
              <span className="num">search-history.json</span> (JSON format).
            </p>
            <Link to="/new" className="pill primary" style={{ alignSelf: 'flex-start' }}>
              New migration
            </Link>
          </section>
        )}
        {[...jobs].sort((a, b) => order(a) - order(b) || b.id - a.id).map((j) => (
          <JobCard key={j.id} j={j} />
        ))}
        <div className="stack">
          <HealthCard />
          <section className="card" aria-label="Tips">
            <h2>Tips</h2>
            <Tip icon="speed" bg="#3A1D22" color="#FF4E45" title="Premium makes runs faster.">
              With no ads, each video takes about 13 s. Ads add 5–30 s to the videos that have them.
            </Tip>
            <Tip icon="shield" bg="#1D2A3A" color="#3EA6FF" title="Start with a trial.">
              Replay a few items, then check them in YouTube history before the full run.
            </Tip>
          </section>
        </div>
      </div>
    </Shell>
  );
}

function Tip({ icon, bg, color, title, children }: { icon: 'speed' | 'shield'; bg: string; color: string; title: string; children: string }) {
  return (
    <div style={{ display: 'flex', gap: 14 }}>
      <div style={{ width: 96, height: 54, flexShrink: 0, borderRadius: 4, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={26} color={color} />
      </div>
      <span className="small muted">
        <span style={{ color: '#fff', fontWeight: 500 }}>{title}</span> {children}
      </span>
    </div>
  );
}

function JobCard({ j }: { j: JobSummary }) {
  const [run, busy] = useAction();
  const done = processed(j);
  const left = remaining(j);
  const planned = done + left;
  const pct = planned ? Math.round((done / planned) * 100) : 0;
  const setup = j.status === 'draft' || !j.confirmed;
  const heading = { running: 'Current migration', paused: 'Paused', ready: 'Ready to start', draft: 'Waiting to start', completed: 'Completed' }[j.status];
  return (
    <section className="card" aria-label={j.name}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{heading}</h2>
        <StatusBadge status={j.status} live={j.live} />
      </div>
      <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
        <div className="thumb" style={{ width: 136, height: 76, background: letterColor(j.id) }}>
          <span style={{ fontSize: 30, fontWeight: 500 }}>{letter(j.name)}</span>
          {planned > 0 && (
            <div className="bar" style={{ height: 4, background: 'transparent' }}>
              <div style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>
        <div className="col">
          <span className="ellipsis" style={{ fontSize: 15, fontWeight: 500 }}>
            {j.name}
          </span>
          <span className="small muted ellipsis">{j.identity?.email ? `Into ${j.identity.email}` : `Created ${day(j.created_at)}`}</span>
        </div>
      </div>
      <div>
        {setup ? (
          <>
            <div className="kv">
              <span>Imported entries</span>
              <span className="num">{fmt(j.total)}</span>
            </div>
            <div className="kv">
              <span>To replay</span>
              <span className="num">{fmt(left)}</span>
            </div>
            <div className="kv">
              <span>Estimate</span>
              <span>~{duration(j.estimateSec)}</span>
            </div>
            <div className="kv">
              <span>Next step</span>
              <span className="warn-text">{j.total === 0 ? 'Add Takeout files' : 'Sign in and confirm the account'}</span>
            </div>
          </>
        ) : (
          <>
            <div className="kv">
              <span>Progress</span>
              <span className="num">
                {fmt(done)} / {fmt(planned)} · {pct}%
              </span>
            </div>
            <div className="kv">
              <span>Done</span>
              <span className="num">{fmt(j.counts.done)}</span>
            </div>
            <div className="kv">
              <span>Failed</span>
              <span className={`num ${j.counts.failed ? 'warn-text' : ''}`}>{fmt(j.counts.failed)}</span>
            </div>
            <div className="kv">
              <span>Replaying</span>
              <span>{monthYear(j.reached)}</span>
            </div>
            {j.status === 'paused' && j.pause_reason ? (
              <div className="kv">
                <span>Paused</span>
                <span className="warn-text">{pauseText(j.pause_reason)}</span>
              </div>
            ) : (
              left > 0 && (
                <div className="kv">
                  <span>Time left</span>
                  <span className="num" title={finishesAt(j.estimateSec)}>
                    {duration(j.estimateSec)}
                  </span>
                </div>
              )
            )}
          </>
        )}
      </div>
      <div className="row">
        {setup ? (
          <>
            <Link to={`/new/${j.id}/${j.total === 0 ? 'import' : 'account'}`} className="pill">
              Continue setup
            </Link>
            <Link to={`/new/${j.id}/rules`} className="pill text">
              Edit rules
            </Link>
          </>
        ) : (
          <>
            <Link to={`/m/${j.id}`} className="pill">
              Go to migration dashboard
            </Link>
            {j.status === 'running' ? (
              <button type="button" className="pill" disabled={busy || j.live?.phase === 'pausing'} onClick={() => run(() => post(`/api/jobs/${j.id}/pause`))}>
                Pause
              </button>
            ) : (
              j.status !== 'completed' && (
                <button type="button" className="pill" disabled={busy} onClick={() => run(() => post(`/api/jobs/${j.id}/start`))}>
                  Resume
                </button>
              )
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function HealthCard() {
  const { data: s } = useLive<SystemInfo>('/api/system', (p) => p.type === 'job', 3000);
  const row = (ok: boolean | null, label: string, value: string) => (
    <div className="kv plain">
      <span className="row" style={{ gap: 8 }}>
        <span className="dot" style={{ background: ok === null ? '#909090' : ok ? '#2BA640' : '#F9AB00' }} />
        {label}
      </span>
      <span className="muted">{value}</span>
    </div>
  );
  return (
    <section className="card" aria-label="Server">
      <h2>Server health</h2>
      {!s ? (
        <Spinner />
      ) : (
        <div>
          {row(s.chrome.up, 'Chrome', s.chrome.up ? `Running${s.chrome.profile ? ` · ${s.chrome.profile}` : ''}` : 'Not reachable')}
          {row(s.liveView, 'Live browser view', s.liveView ? 'Ready' : 'Not configured')}
          {row(s.database, 'Progress database', s.database ? 'OK' : 'Error')}
          {row(
            s.cliRunner ? false : null,
            'Runner',
            s.runner.phase !== 'idle' ? `Migration #${s.runner.jobId} · ${s.runner.phase}` : s.cliRunner ? 'A command-line run is active' : 'Idle',
          )}
          {row(
            !s.notifications.on ? null : s.notifications.last ? s.notifications.last.ok : null,
            'Notifications',
            !s.notifications.on
              ? 'Off'
              : s.notifications.last && !s.notifications.last.ok
                ? `Last one failed: ${s.notifications.last.error}`
                : 'On',
          )}
        </div>
      )}
    </section>
  );
}

function NotificationsCard() {
  const [c, setC] = useState<NotifyConfig | null>(null);
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void get<NotifyConfig>('/api/notifications').then((r) => {
      setC(r);
      setUrl(r.url);
    });
  }, []);
  if (!c) return null;
  const save = async (patch: Partial<NotifyConfig>) => {
    setMsg(null);
    try {
      const { last: _l, ...cur } = c;
      const r = await put<NotifyConfig>('/api/notifications', { ...cur, ...patch });
      setC(r);
      setUrl(r.url);
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    }
  };
  const test = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (url.trim() !== c.url && !(await save({ url }))) return;
      await post('/api/notifications/test');
      setMsg({ ok: true, text: 'Sent. Check your phone or Home Assistant.' });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" aria-label="Notifications">
      <h2>Notifications</h2>
      <span className="small muted">
        Get a message when a migration pauses itself (signed out, watch history paused, a bot check…) or finishes, instead of
        finding out later. Works with ntfy (app on your phone), Home Assistant webhooks, or anything that accepts a POST.
      </span>
      <div className="fld">
        <label htmlFor="nurl">Webhook URL</label>
        <input
          id="nurl"
          type="url"
          placeholder="https://ntfy.sh/your-secret-topic"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => url.trim() !== c.url && void save({ url })}
        />
      </div>
      <div className="col" style={{ gap: 4 }}>
        <span className="small muted">Format</span>
        <label className="rd">
          <input type="radio" name="nfmt" checked={c.format === 'ntfy'} onChange={() => void save({ format: 'ntfy' })} />
          <span className="col">
            <span>Text (ntfy)</span>
            <span className="small muted">Message as plain text, title and priority in headers</span>
          </span>
        </label>
        <label className="rd">
          <input type="radio" name="nfmt" checked={c.format === 'json'} onChange={() => void save({ format: 'json' })} />
          <span className="col">
            <span>JSON (Home Assistant, n8n…)</span>
            <span className="small muted">{'{ title, message, event, jobId, jobName }'}</span>
          </span>
        </label>
      </div>
      <div className="col" style={{ gap: 4 }}>
        <span className="small muted">Send one when a migration</span>
        <label className="rd">
          <input type="checkbox" checked={c.onPause} onChange={(e) => void save({ onPause: e.target.checked })} />
          <span>pauses itself or stops with an error</span>
        </label>
        <label className="rd">
          <input type="checkbox" checked={c.onFinish} onChange={(e) => void save({ onFinish: e.target.checked })} />
          <span>finishes</span>
        </label>
      </div>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <button type="button" className="pill" disabled={busy || !url.trim()} onClick={() => void test()}>
          Send a test
        </button>
        {msg && <span className={`small ${msg.ok ? 'muted' : 'err-text'}`}>{msg.text}</span>}
      </div>
      <span className="xs muted">Anyone who knows an ntfy topic can read it: pick a long, random topic name.</span>
    </section>
  );
}

export function System() {
  const { data: s } = useLive<SystemInfo>('/api/system', (p) => p.type === 'job', 3000);
  return (
    <Shell>
      <h1>System</h1>
      <div className="cards">
        <HealthCard />
        <NotificationsCard />
        <section className="card">
          <h2>Browser</h2>
          <div>
            <div className="kv">
              <span>Chrome version</span>
              <span className="num">{s?.chrome.version ?? '–'}</span>
            </div>
            <div className="kv">
              <span>Active profile</span>
              <span className="num">{s?.chrome.profile ?? '–'}</span>
            </div>
          </div>
          <span className="small muted">
            Each migration has its own Chrome profile (its own Google sign-in). Only one migration runs at a time; the server
            restarts Chrome with the right profile when you switch.
          </span>
        </section>
      </div>
    </Shell>
  );
}

export function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="center-page">
      <form
        className="card"
        style={{ maxWidth: 400, width: '100%', flex: 'none' }}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            await post('/api/login', { password: pw });
            onDone();
          } catch (x) {
            setErr((x as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="logo">
          <LogoMark />
          <span className="logo-text">Rewind Relay</span>
        </div>
        <h1 style={{ fontSize: 20 }}>Sign in to your server</h1>
        <div className="fld">
          <label htmlFor="pw">Dashboard password</label>
          <input id="pw" type="password" autoComplete="current-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        </div>
        {err && <div className="error-box">{err}</div>}
        <button type="submit" className="pill primary" disabled={busy || !pw}>
          Sign in
        </button>
        <span className="xs muted">The password is set on the server (RR_PASSWORD).</span>
      </form>
    </div>
  );
}

export async function checkSession(): Promise<boolean> {
  return (await get<{ authed: boolean }>('/api/session')).authed;
}
