// The migration's Rules & pacing, Live browser and Activity log pages.

import { useEffect, useState } from 'react';
import { del, get, type EventRow } from '../api';
import { AccountPanel } from '../components/AccountPanel';
import { RulesForm } from '../components/RulesForm';
import { Shell, Spinner } from '../components/Shell';
import { dayTime } from '../format';
import { navigate, useAction, useJob, usePush } from '../lib';

export function RulesPage({ id }: { id: number }) {
  const { data: j, setData } = useJob(id);
  const [run, busy] = useAction();
  return (
    <Shell job={j}>
      {!j ? (
        <Spinner />
      ) : (
        <>
          <h1>Rules & pacing</h1>
          {j.status === 'running' && <div className="note-box">Changes apply from the next item. Toggles re-plan only items that aren’t done.</div>}
          <RulesForm job={j} onChanged={setData} />
          <section className="card" style={{ flex: 'none', borderColor: '#5c2b2b' }}>
            <h2>Delete this migration</h2>
            <span className="muted small">
              Removes its imported history and progress from this server. Its Chrome profile (and Google sign-in) stays on
              disk under <span className="num">profiles/{j.profile}</span>.
            </span>
            <button
              type="button"
              className="pill"
              style={{ alignSelf: 'flex-start' }}
              disabled={busy || j.status === 'running'}
              onClick={() => {
                if (!confirm(`Delete “${j.name}” and all its progress?`)) return;
                void run(async () => {
                  await del(`/api/jobs/${j.id}`);
                  navigate('/');
                });
              }}
            >
              Delete migration
            </button>
          </section>
        </>
      )}
    </Shell>
  );
}

export function BrowserPage({ id }: { id: number }) {
  const { data: j, setData } = useJob(id);
  return (
    <Shell job={j}>
      {!j ? (
        <Spinner />
      ) : (
        <>
          <h1>Live browser</h1>
          <AccountPanel job={j} onChanged={setData} />
        </>
      )}
    </Shell>
  );
}

export function LogPage({ id }: { id: number }) {
  const { data: j } = useJob(id);
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [more, setMore] = useState(true);
  useEffect(() => {
    get<{ events: EventRow[] }>(`/api/jobs/${id}/events?limit=100`).then((r) => {
      setEvents(r.events.reverse());
      setMore(r.events.length === 100);
    });
  }, [id]);
  usePush((p) => {
    if (p.jobId === id && p.type === 'event') setEvents((ev) => (ev && !ev.some((e) => e.id === p.event.id) ? [p.event, ...ev] : ev));
  });
  const older = async () => {
    const oldest = events?.at(-1)?.id;
    const r = await get<{ events: EventRow[] }>(`/api/jobs/${id}/events?limit=200${oldest ? `&before=${oldest}` : ''}`);
    setEvents((ev) => [...(ev ?? []), ...r.events.reverse()]);
    setMore(r.events.length === 200);
  };
  return (
    <Shell job={j}>
      <h1>Activity log</h1>
      <section className="card" style={{ flex: 'none' }}>
        {!events ? (
          <Spinner />
        ) : !events.length ? (
          <span className="muted">Nothing yet.</span>
        ) : (
          <div>
            {events.map((e) => (
              <div className="act" key={e.id} style={e === events[0] ? { borderTop: 0 } : undefined}>
                <span className="num small muted" style={{ flexShrink: 0, width: 150 }}>
                  {dayTime(e.ts)}
                </span>
                <span className={e.level !== 'info' ? 'warn-text' : ''} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  {e.message}
                </span>
              </div>
            ))}
          </div>
        )}
        {more && events && events.length > 0 && (
          <button type="button" className="link-caps" onClick={older}>
            Load older
          </button>
        )}
      </section>
    </Shell>
  );
}
