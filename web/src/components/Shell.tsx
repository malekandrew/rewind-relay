// Studio-style frame (PLAN §7a): header, sidebar, and on phones a compact top bar + bottom nav.

import { useState, type ReactNode } from 'react';
import { post, type JobStatus, type JobSummary } from '../api';
import { Icon, LogoMark, type IconName } from '../icons';
import { letter, letterColor } from '../format';
import { Link, navigate, useLocation } from '../lib';

export function StatusBadge({ status, live }: { status: JobStatus; live?: JobSummary['live'] }) {
  if (live?.phase === 'pausing') return <span className="badge paused">Pausing</span>;
  if (live?.phase === 'starting') return <span className="badge running">Starting</span>;
  if (status === 'running')
    return (
      <span className="badge running">
        <Icon name="play" size={12} />
        Running
      </span>
    );
  return <span className={`badge ${status}`}>{status}</span>;
}

interface NavItem {
  to: string;
  icon: IconName;
  label: string;
  short?: string;
}

export function Shell({ job, children, flush }: { job?: JobSummary | null; children: ReactNode; flush?: boolean }) {
  const { path } = useLocation();
  const [q, setQ] = useState('');
  const base = job ? `/m/${job.id}` : '';
  const nav: NavItem[] = job
    ? [
        { to: base, icon: 'dashboard', label: 'Dashboard' },
        { to: `${base}/entries`, icon: 'entries', label: 'Entries' },
        { to: `${base}/rules`, icon: 'tune', label: 'Rules & pacing', short: 'Rules' },
        { to: `${base}/browser`, icon: 'monitor', label: 'Live browser', short: 'Browser' },
        { to: `${base}/log`, icon: 'history', label: 'Activity log', short: 'Log' },
      ]
    : [
        { to: '/', icon: 'dashboard', label: 'Migrations' },
        { to: '/system', icon: 'server', label: 'System' },
      ];

  return (
    <>
      <header className="header">
        <Link to="/" className="logo" aria-label="Rewind Relay home">
          <LogoMark />
          <span className="logo-text">Rewind Relay</span>
        </Link>
        <span className="spacer phone-only" />
        {job && (
          <span className="phone-only">
            <StatusBadge status={job.status} live={job.live} />
          </span>
        )}
        <div className="search">
          {job && (
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                navigate(`${base}/entries?q=${encodeURIComponent(q)}`);
              }}
            >
              <Icon name="search" size={22} color="#AAAAAA" />
              <label htmlFor="hsearch" className="sr-only">
                Search this migration
              </label>
              <input id="hsearch" type="search" placeholder="Search this migration" value={q} onChange={(e) => setQ(e.target.value)} />
            </form>
          )}
        </div>
        <div className="row desk-only" style={{ flexWrap: 'nowrap' }}>
          <Link to="/new" className="btn-outline">
            <Icon name="add" size={22} color="#FF4E45" />
            NEW MIGRATION
          </Link>
          <a className="ib" href="https://github.com/malekandrew/rewind-relay#readme" target="_blank" rel="noreferrer" aria-label="Help">
            <Icon name="help" />
          </a>
        </div>
      </header>

      <div className="layout">
        <nav className="sidebar" aria-label={job ? 'Migration' : 'Main'}>
          <div className="side-id">
            {job ? (
              <>
                <span className="avatar-xl" style={{ background: letterColor(job.id) }}>
                  {letter(job.name)}
                </span>
                <span style={{ fontSize: 15, fontWeight: 500, paddingTop: 8 }}>Your migration</span>
                <span className="small muted ellipsis" style={{ maxWidth: '100%' }}>
                  {job.name}
                </span>
              </>
            ) : (
              <>
                <span className="avatar-xl">
                  <Icon name="server" size={56} color="#AAAAAA" />
                </span>
                <span style={{ fontSize: 15, fontWeight: 500, paddingTop: 8 }}>Your server</span>
                <span className="num small muted">{location.host}</span>
              </>
            )}
          </div>
          {nav.map((n) => (
            <Link key={n.to} to={n.to} className={`sn ${path === n.to ? 'sn-on' : ''}`}>
              <Icon name={n.icon} />
              {n.label}
            </Link>
          ))}
          <div className="side-foot">
            {job && (
              <Link to="/" className="sn">
                <Icon name="back" />
                All migrations
              </Link>
            )}
            <button
              type="button"
              className="sn"
              onClick={async () => {
                await post('/api/logout').catch(() => undefined);
                location.href = '/';
              }}
            >
              <Icon name="logout" />
              Sign out
            </button>
          </div>
        </nav>

        <main className={`main ${flush ? 'main-flush' : ''}`}>{children}</main>
      </div>

      <nav className="bottom-nav" aria-label="Sections">
        {(job ? nav.slice(0, 4) : [...nav, { to: '/new', icon: 'add' as IconName, label: 'New' }]).map((n) => (
          <Link key={n.to} to={n.to} className={`bn ${path === n.to ? 'bn-on' : ''}`}>
            <Icon name={n.icon} />
            {n.short ?? n.label}
          </Link>
        ))}
      </nav>
    </>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="row muted" style={{ padding: 24 }}>
      <span className="spinner" />
      {label ?? 'Loading…'}
    </div>
  );
}
