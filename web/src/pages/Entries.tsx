// Entries (S-Entries): Studio Content-style table with tabs, status chips, search and paging.

import { useEffect, useState } from 'react';
import { post, type EntriesPage, type EntryStatus, type EntryView, type Overview } from '../api';
import { Shell, Spinner } from '../components/Shell';
import { day, entrySub, entryTitle, entryUrl, evidenceText, fmt, STATUS_DOT, STATUS_LABEL, thumbUrl } from '../format';
import { Icon } from '../icons';
import { navigate, useAction, useJob, useLive, useLocation } from '../lib';

const TABS = [
  { id: 'all', label: 'All', q: {} },
  { id: 'videos', label: 'Videos', q: { kind: 'watch', source: 'youtube' } },
  { id: 'searches', label: 'Searches', q: { kind: 'search' } },
  { id: 'music', label: 'Music', q: { kind: 'watch', source: 'music' } },
  { id: 'posts', label: 'Posts', q: { kind: 'post' } },
  { id: 'subscriptions', label: 'Subscriptions', q: { kind: 'subscribe' } },
  { id: 'library', label: 'Library', q: { kind: 'library_add' } },
] as const;
/** Tabs that only show when the migration has that kind. */
const OPTIONAL_TAB: Record<string, string> = { posts: 'post', subscriptions: 'subscribe', library: 'library_add' };
const CHIPS: (EntryStatus | 'all')[] = ['all', 'done', 'skipped', 'failed', 'pending'];

export function Entries({ id }: { id: number }) {
  const { data: j } = useJob(id);
  const { query } = useLocation();
  const tab = TABS.find((t) => t.id === query.get('tab')) ?? TABS[0];
  const status = (query.get('status') as EntryStatus | null) ?? null;
  const q = query.get('q') ?? '';
  const page = Math.max(0, Number(query.get('page') ?? 0));
  const limit = [30, 50, 100].includes(Number(query.get('n'))) ? Number(query.get('n')) : 30;

  const set = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(location.search);
    for (const [k, v] of Object.entries(patch)) (v === null || v === '' ? p.delete(k) : p.set(k, v));
    if (!('page' in patch)) p.delete('page');
    const s = p.toString();
    navigate(`/m/${id}/entries${s ? `?${s}` : ''}`, true);
  };

  const params = new URLSearchParams({ ...tab.q, offset: String(page * limit), limit: String(limit) });
  if (status) params.set('status', status);
  if (q) params.set('q', q);
  const { data, reload } = useLive<EntriesPage>(`/api/jobs/${id}/entries?${params}`, (p) => p.jobId === id && p.type !== 'event', 2000);
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const [run, busy] = useAction();
  const act = (action: 'skip' | 'unskip' | 'retry', body: object) =>
    run(async () => {
      await post(`/api/jobs/${id}/entries/${action}`, body);
      await reload();
    });

  const total = data?.total ?? 0;
  const from = total ? page * limit + 1 : 0;
  const to = Math.min(total, (page + 1) * limit);
  const has = (kind: string) => (j?.byKindStatus[kind] && Object.values(j.byKindStatus[kind]).some(Boolean)) ?? false;

  return (
    <Shell job={j} flush>
      <h1 style={{ margin: '0 32px 8px' }} className="desk-only">
        Migration entries
      </h1>
      <div className="tabs" role="tablist">
        {TABS.filter((t) => !OPTIONAL_TAB[t.id] || has(OPTIONAL_TAB[t.id]!) || t.id === tab.id).map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={t.id === tab.id} className={`tab ${t.id === tab.id ? 'on' : ''}`} onClick={() => set({ tab: t.id === 'all' ? null : t.id })}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="row" style={{ padding: '12px 24px' }}>
        <Icon name="filter" color="#AAAAAA" />
        {CHIPS.map((c) => (
          <button key={c} type="button" className={`chip ${(status ?? 'all') === c ? 'on' : ''}`} onClick={() => set({ status: c === 'all' ? null : c })}>
            {c === 'all' ? 'All' : STATUS_LABEL[c]}
            {c !== 'all' && data && <span className="num">{fmt(data.byStatus[c])}</span>}
          </button>
        ))}
        <form
          className="fld"
          style={{ flex: '1 1 200px', maxWidth: 320, padding: '4px 12px' }}
          onSubmit={(e) => {
            e.preventDefault();
            set({ q: text.trim() || null });
          }}
        >
          <label htmlFor="eq" className="sr-only">
            Search entries
          </label>
          <input id="eq" type="search" placeholder="Search title, channel, query, video ID" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== q && set({ q: text.trim() || null })} />
        </form>
        {(data?.byStatus.failed ?? 0) > 0 && (
          <button type="button" className="pill" disabled={busy} onClick={() => act('retry', { allFailed: true })}>
            <Icon name="refresh" size={20} />
            Retry all failed
          </button>
        )}
      </div>
      <div style={{ background: '#282828', borderTop: '1px solid #3E3E3E' }}>
        <div className="tr th" style={{ borderTop: 0 }}>
          <span>Item</span>
          <span>Status</span>
          <span>Originally</span>
          <span>Evidence</span>
          <span />
        </div>
        {!data && <Spinner />}
        {data?.rows.map((e) => <Row key={e.id} e={e} busy={busy} act={act} j={j} />)}
        {data && !data.rows.length && <div style={{ padding: '40px 24px', textAlign: 'center', borderTop: '1px solid #3E3E3E' }} className="muted">No entries match these filters.</div>}
        <div className="pager">
          <label>
            Rows per page:{' '}
            <select value={limit} onChange={(e) => set({ n: e.target.value })}>
              {[30, 50, 100].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <span className="num">
            {fmt(from)}–{fmt(to)} of {fmt(total)}
          </span>
          <button type="button" className="ib" aria-label="Previous page" disabled={page === 0} onClick={() => set({ page: String(page - 1) })}>
            <Icon name="prev" />
          </button>
          <button type="button" className="ib" aria-label="Next page" disabled={to >= total} onClick={() => set({ page: String(page + 1) })}>
            <Icon name="next" />
          </button>
        </div>
      </div>
    </Shell>
  );
}

function Row({ e, busy, act, j }: { e: EntryView; busy: boolean; act: (a: 'skip' | 'unskip' | 'retry', b: object) => void; j: Overview | null }) {
  const canRetry = e.status === 'failed' || e.status === 'done';
  const canSkip = e.status === 'pending' || e.status === 'failed';
  const canUnskip = e.status === 'skipped' && e.skip_reason === 'user';
  const ev = evidenceText(e);
  const url = entryUrl(e);
  return (
    <div className="tr">
      <div className="item">
        {e.kind === 'watch' && e.video_id ? (
          <div className="thumb" style={{ width: 96, height: 54 }}>
            <img src={thumbUrl(e.video_id)} alt="" loading="lazy" onError={(x) => (x.currentTarget.style.display = 'none')} />
            {e.status === 'done' && (
              <div className="bar">
                <div style={{ width: '100%' }} />
              </div>
            )}
          </div>
        ) : (
          <span className="thumb" style={{ width: 96, height: 54, background: '#1F1F1F' }}>
            <Icon
              name={e.kind === 'search' ? 'search' : e.kind === 'post' ? 'post' : e.kind === 'subscribe' ? 'subscriptions' : e.kind === 'library_add' ? 'bookmark' : 'file'}
              color="#AAAAAA"
            />
          </span>
        )}
        <div className="col">
          {url ? (
            <a href={url} target="_blank" rel="noreferrer" className="ellipsis" style={{ fontWeight: 500, color: '#fff', textDecoration: 'none' }} title={entryTitle(e)}>
              {entryTitle(e)}
            </a>
          ) : (
            <span className="ellipsis" style={{ fontWeight: 500 }}>
              {entryTitle(e)}
            </span>
          )}
          <span className="small muted ellipsis">
            {e.seq ? `#${fmt(e.seq)}` : ''}
            {entrySub(e) ? ` · ${entrySub(e)}` : ''}
            <span className="phone-only"> · {day(e.source_time)}</span>
          </span>
        </div>
      </div>
      <span className="row c-status" style={{ gap: 8, flexWrap: 'nowrap' }}>
        <span className="dot" style={{ background: STATUS_DOT[e.status] }} />
        {STATUS_LABEL[e.status]}
        {e.attempts > 1 && <span className="xs muted">· {e.attempts} tries</span>}
      </span>
      <span className="muted c-date" title={e.time_basis === 'inferred' ? 'No date in Takeout: placed by your history' : undefined}>
        {e.time_basis === 'inferred' ? `≈ ${day(e.source_time)}` : day(e.source_time)}
      </span>
      <span className="small muted c-ev" style={{ overflowWrap: 'anywhere' }} title={ev}>
        {ev.length > 90 ? ev.slice(0, 90) + '…' : ev}
      </span>
      <span className="actions">
        {canRetry && (
          <button type="button" className="ib" aria-label="Replay again" title="Replay again" disabled={busy || j?.live?.entryId === e.id} onClick={() => act('retry', { ids: [e.id] })}>
            <Icon name="refresh" />
          </button>
        )}
        {canSkip && (
          <button type="button" className="ib" aria-label="Skip" title="Skip (never replayed)" disabled={busy} onClick={() => act('skip', { ids: [e.id] })}>
            <Icon name="skip" />
          </button>
        )}
        {canUnskip && (
          <button type="button" className="ib" aria-label="Unskip" title="Unskip" disabled={busy} onClick={() => act('unskip', { ids: [e.id] })}>
            <Icon name="undo" />
          </button>
        )}
      </span>
    </div>
  );
}
