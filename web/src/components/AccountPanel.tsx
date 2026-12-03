// Step 3 · Account (S-Account), also the migration's "Live browser" page: the server's own
// Chrome through noVNC, the "Before you start" checks, and Confirm account.

import { useEffect, useState, type ReactNode } from 'react';
import { get, patch, post, type AccountCheck, type Overview } from '../api';
import { Icon } from '../icons';
import { useAction } from '../lib';

type Prep = 'preparing' | 'ready' | 'error';

export function AccountPanel({ job, onChanged, aside }: { job: Overview; onChanged: (o: Overview) => void; aside?: ReactNode }) {
  const running = job.status === 'running' || !!job.live;
  const [prep, setPrep] = useState<Prep>('preparing');
  const [prepError, setPrepError] = useState<string | null>(null);
  const [vnc, setVnc] = useState<string | null | undefined>(undefined);
  const [check, setCheck] = useState<AccountCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [run, busy] = useAction();
  const [nonce, setNonce] = useState(0);

  // Put this migration's Chrome profile on screen (restarts Chrome if another one runs).
  useEffect(() => {
    let live = true;
    setPrep('preparing');
    setCheck(null);
    (async () => {
      try {
        await post(`/api/jobs/${job.id}/browser`);
        if (!live) return;
        setPrep('ready');
        setNonce((n) => n + 1);
        const v = await get<{ url: string | null }>('/api/vnc');
        if (live) setVnc(v.url);
        if (!running) void doCheck();
      } catch (e) {
        if (!live) return;
        setPrep('error');
        setPrepError((e as Error).message);
        const v = await get<{ url: string | null }>('/api/vnc').catch(() => ({ url: null }));
        if (live) setVnc(v.url);
      }
    })();
    get<{ profiles: string[] }>('/api/profiles')
      .then((p) => live && setProfiles(p.profiles))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, job.profile]);

  async function doCheck() {
    setChecking(true);
    setCheckErr(null);
    try {
      setCheck(await post<AccountCheck>(`/api/jobs/${job.id}/account/check`));
    } catch (e) {
      setCheckErr((e as Error).message);
    } finally {
      setChecking(false);
    }
  }

  const confirm = () =>
    run(async () => onChanged(await post<Overview>(`/api/jobs/${job.id}/account/confirm`, { identityKey: check?.identityKey })), 'Account confirmed');

  const sameAsConfirmed = !!(check?.identityKey && job.confirmed && job.identity && check.email === job.identity.email);
  const who = check?.email ?? check?.channelName ?? 'this account';

  return (
    <div className="dialog-body" style={{ padding: 0 }}>
      <div className="dialog-main" style={{ gap: 14 }}>
        <div className="col" style={{ gap: 4 }}>
          <h2 style={{ fontSize: 22, lineHeight: '28px' }}>{job.confirmed ? 'The server’s browser' : 'Sign in to the new account'}</h2>
          <span className="muted">
            This is the server’s own browser. Sign in to YouTube here once; your password never touches Rewind Relay.
          </span>
        </div>
        {running && (
          <div className="note-box">
            The migration is running in this browser. Watching is fine; clicking or typing here interrupts the current item.
            Don’t open videos on this account during a migration: your own partial view replaces the replayed red bar.
          </div>
        )}
        <div className="vnc">
          <div className="vnc-bar">
            <span className="row" style={{ gap: 6 }}>
              {[0, 1, 2].map((i) => (
                <span key={i} className="dot" style={{ width: 10, height: 10, background: '#555' }} />
              ))}
            </span>
            <span className="vnc-url num">Chrome · profile {job.profile}</span>
            <span className="row xs muted" style={{ gap: 4 }}>
              <span className="dot" style={{ background: prep === 'ready' ? '#2BA640' : prep === 'error' ? '#F9AB00' : '#909090' }} />
              {prep === 'ready' ? 'Live' : prep === 'error' ? 'Problem' : 'Starting'}
            </span>
          </div>
          {prep === 'preparing' ? (
            <div style={{ height: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12 }} className="muted">
              <span className="spinner" />
              Opening this migration’s browser profile…
            </div>
          ) : vnc ? (
            <iframe key={nonce} title="Live browser" src={vnc} allow="clipboard-read; clipboard-write" />
          ) : (
            <div style={{ padding: 24 }} className="muted">
              The live view isn’t available on this server (noVNC is not set up).
            </div>
          )}
        </div>
        {prep === 'error' && <div className="error-box">{prepError}</div>}
        <div className="row">
          {vnc && (
            <a className="pill" href={vnc} target="_blank" rel="noreferrer">
              <Icon name="monitor" size={20} />
              Open full screen
            </a>
          )}
          {!running && (
            <button type="button" className="pill" disabled={checking || prep !== 'ready'} onClick={doCheck}>
              <Icon name="refresh" size={20} />
              Check again
            </button>
          )}
        </div>
        {!running && profiles.length > 1 && (
          <details>
            <summary className="small muted" style={{ cursor: 'pointer' }}>
              Browser profile: <span className="num">{job.profile}</span>
            </summary>
            <div className="row" style={{ marginTop: 10 }}>
              <div className="fld" style={{ maxWidth: 320 }}>
                <label htmlFor="prof">Use the sign-in from another profile</label>
                <select
                  id="prof"
                  value={job.profile}
                  onChange={(e) => run(async () => onChanged(await patch<Overview>(`/api/jobs/${job.id}`, { profile: e.target.value })))}
                >
                  {[...new Set([job.profile, ...profiles])].map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <p className="xs muted">Each profile is its own Chrome with its own Google sign-in and extensions. Changing it asks you to confirm the account again.</p>
          </details>
        )}
      </div>

      <aside className="dialog-side" aria-label="Checks">
        <h2 style={{ fontSize: 16, marginBottom: 6 }}>Before you start</h2>
        {checking && (
          <div className="ck">
            <span className="spinner" />
            <span className="muted">Checking the browser…</span>
          </div>
        )}
        {checkErr && <div className="error-box">{checkErr}</div>}
        {!checking && !check && !checkErr && (
          <div className="ck">
            <span className="muted small">
              {running ? 'Checks run while the migration is paused.' : 'Sign in, then press Check again.'}
            </span>
          </div>
        )}
        {check && !checking && (
          <>
            <Check ok={check.signedIn} title={check.signedIn ? 'Signed in' : 'Not signed in'} sub={check.signedIn ? who : 'Sign in to YouTube in the browser on the left'} />
            {check.signedIn && (
              <Check
                ok={!check.brand ? true : null}
                title={check.brand ? `Brand channel: ${check.channelName ?? 'unnamed'}` : 'Personal account'}
                sub={check.brand ? 'History will go to this channel. Switch to the personal account if that’s not what you want.' : 'History goes to this account'}
              />
            )}
            {check.signedIn && (
              <Check
                ok={check.history === 'on' ? true : check.history === 'off' ? false : null}
                title={check.history === 'off' ? 'Watch history is paused' : check.history === 'on' ? 'Watch history is on' : 'Watch history: couldn’t tell'}
                sub={check.history === 'off' ? 'Turn it on, or every replay is lost' : check.history === 'on' ? 'Paused history would lose every item' : 'Open youtube.com/feed/history and check'}
              />
            )}
            {check.signedIn && (
              <Check
                ok={null}
                title="Search history"
                sub={
                  <>
                    Check it’s on in{' '}
                    <button
                      type="button"
                      className="linkish"
                      disabled={busy}
                      onClick={() =>
                        run(
                          () => post(`/api/jobs/${job.id}/browser/open`, { url: 'https://myactivity.google.com/activitycontrols/youtube' }),
                          'Opened My Activity in the live browser',
                        )
                      }
                    >
                      My Activity
                    </button>{' '}
                    (opens in the live browser, signed in as {who})
                  </>
                }
              />
            )}
          </>
        )}
        {job.confirmed && job.identity && (
          <Check ok title="Confirmed for this migration" sub={`${job.identity.email ?? 'account'}${job.identity.channelName ? ` · ${job.identity.channelName}` : ''}`} />
        )}
        {check?.signedIn && !checking && !sameAsConfirmed && (
          <div className="ck" style={{ flexDirection: 'column', gap: 8 }}>
            {job.confirmed && <span className="small warn-text">This isn’t the account you confirmed before.</span>}
            <button type="button" className="pill primary wrap" disabled={busy || check.history === 'off'} onClick={confirm}>
              Use {who} for this migration
            </button>
          </div>
        )}
        {aside}
      </aside>
    </div>
  );
}

function Check({ ok, title, sub }: { ok: boolean | null; title: string; sub: ReactNode }) {
  return (
    <div className="ck">
      <Icon name={ok === true ? 'checkCircle' : ok === false ? 'errorCircle' : 'warning'} color={ok === true ? '#2BA640' : ok === false ? '#FF4E45' : '#FDD663'} />
      <div className="col">
        <span style={{ fontWeight: 500 }}>{title}</span>
        <span className="small muted">{sub}</span>
      </div>
    </div>
  );
}
