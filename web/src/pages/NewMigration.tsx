// New migration dialog: Export → Import → Rules → Account (PLAN §12.5; S-Import, S-Rules, S-Account).
// Routes: /new, /new/export|import (nothing created yet), /new/:id/export|import|rules|account.
// The draft is saved as you go.

import { useEffect, useState } from 'react';
import { patch, post, type Overview } from '../api';
import { AccountPanel } from '../components/AccountPanel';
import { ExportStep } from '../components/ExportStep';
import { ImportStep } from '../components/ImportStep';
import { QuietHours, RulesForm } from '../components/RulesForm';
import { Spinner } from '../components/Shell';
import { duration, fmt } from '../format';
import { Icon } from '../icons';
import { Link, navigate, useAction, useJob, useToast } from '../lib';

const STEPS = ['export', 'import', 'rules', 'account'] as const;
export type Step = (typeof STEPS)[number];
const LABEL: Record<Step, string> = { export: 'Export', import: 'Import', rules: 'Rules', account: 'Account' };

/** Once the guide has been read (or skipped), new migrations open on Import. Per browser. */
const GUIDE_KEY = 'rr.exportGuideSeen';
export const guideSeen = () => {
  try {
    return localStorage.getItem(GUIDE_KEY) === '1';
  } catch {
    return false;
  }
};
const markGuideSeen = () => {
  try {
    localStorage.setItem(GUIDE_KEY, '1');
  } catch {
    /* private mode: show it again next time */
  }
};

export function NewMigration({ id, step }: { id: number | null; step: Step | null }) {
  const first: Step = step ?? (guideSeen() ? 'import' : 'export');
  if (id === null) return <Dialog job={null} step={first === 'export' ? 'export' : 'import'} setJob={() => {}} />;
  return <Existing id={id} step={first} />;
}

function Existing({ id, step }: { id: number; step: Step }) {
  const { data, setData, error } = useJob(id);
  if (error) return <div className="center-page error-box">{error}</div>;
  if (!data) return <div className="dialog-page"><Spinner /></div>;
  return <Dialog job={data} step={step} setJob={setData} />;
}

function Dialog({ job, step, setJob }: { job: Overview | null; step: Step; setJob: (o: Overview) => void }) {
  const toast = useToast();
  const [run, busy] = useAction();
  const [name, setName] = useState(job?.name ?? '');
  useEffect(() => setName((n) => n || job?.name || ''), [job?.name]);
  const idx = STEPS.indexOf(step);
  const go = (s: Step) => {
    if (s !== 'export') markGuideSeen();
    navigate(job ? `/new/${job.id}/${s}` : `/new/${s}`);
  };
  // Watch or search history is the one thing a migration needs (PLAN §12.5).
  const hasItems = !!job?.imports.some((i) => ['watch', 'search', 'mixed'].includes(i.kind));

  const saveName = async () => {
    if (job && name.trim() && name.trim() !== job.name) {
      try {
        setJob(await patch<Overview>(`/api/jobs/${job.id}`, { name: name.trim() }));
      } catch (e) {
        toast((e as Error).message);
      }
    }
  };

  const create = async (): Promise<Overview | null> => {
    if (!name.trim()) {
      toast('Give the migration a name first');
      return null;
    }
    try {
      const o = await post<Overview>('/api/jobs', { name: name.trim() });
      navigate(`/new/${o.id}/import`, true);
      setJob(o);
      return o;
    } catch (e) {
      toast((e as Error).message);
      return null;
    }
  };

  const toReplay = job ? (job.counts.pending ?? 0) + (job.counts.in_progress ?? 0) : 0;

  return (
    <div className="dialog-page">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-title">
        <div className="dialog-head">
          <h1 id="dlg-title" className="ellipsis">
            {step === 'import' || step === 'export' ? 'New migration' : (job?.name ?? 'New migration')}
          </h1>
          {job && <span className="tag">Saved as draft</span>}
          <Link to="/" className="ib" aria-label="Close" onClick={() => void saveName()}>
            <Icon name="close" />
          </Link>
        </div>
        <ol className="steps" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s} className={i < idx ? 'done' : i === idx ? 'cur' : ''} aria-current={i === idx ? 'step' : undefined}>
              <button type="button" disabled={i > 1 && (!job || !hasItems)} onClick={() => go(s)}>
                {LABEL[s]}
              </button>
              {i < STEPS.length - 1 && <span className={`line ${i < idx ? 'done' : ''}`} />}
              <span className="circle">{i < idx && <Icon name="check" size={14} color="#0F0F0F" />}</span>
            </li>
          ))}
        </ol>

        {step === 'export' && <ExportStep />}
        {step === 'import' && <ImportStep job={job} onCreate={create} onChanged={setJob} name={name} setName={setName} />}
        {step === 'rules' && job && <RulesForm job={job} onChanged={setJob} inDialog />}
        {step === 'account' && job && (
          <div className="pad">
            <AccountPanel
              job={job}
              onChanged={setJob}
              aside={
                <div className="ck" style={{ flexDirection: 'column', gap: 8 }}>
                  <span style={{ fontWeight: 500 }}>When to run</span>
                  <label className="rd" style={{ alignItems: 'center' }}>
                    <input
                      type="radio"
                      name="when"
                      checked={!job.settings.quietHours}
                      onChange={() => run(async () => setJob(await patch<Overview>(`/api/jobs/${job.id}`, { settings: { quietHours: null } })))}
                    />
                    Around the clock
                  </label>
                  <label className="rd" style={{ alignItems: 'center' }}>
                    <input
                      type="radio"
                      name="when"
                      checked={!!job.settings.quietHours}
                      onChange={() => run(async () => setJob(await patch<Overview>(`/api/jobs/${job.id}`, { settings: { quietHours: [8, 1] } })))}
                    />
                    With quiet hours
                  </label>
                  {job.settings.quietHours && (
                    <QuietHours value={job.settings.quietHours} onSave={(v) => run(async () => setJob(await patch<Overview>(`/api/jobs/${job.id}`, { settings: { quietHours: v } })))} />
                  )}
                </div>
              }
            />
          </div>
        )}

        <div className="dialog-foot">
          {step === 'export' && <span className="note">Already have your files? Go straight to Import.</span>}
          {step === 'import' && (
            <span className="note">
              <Icon name="lock" color="#AAAAAA" />
              Files stay on this server. Nothing is uploaded anywhere else.
            </span>
          )}
          {step === 'rules' && <span className="note">Only items that aren’t done yet are re-planned when rules change.</span>}
          {step === 'account' && (
            <span className="note">
              <span>
                <span className="num" style={{ color: '#fff' }}>
                  {fmt(toReplay)}
                </span>{' '}
                items · about {duration(job?.estimateSec ?? 0)} · you can pause any time
              </span>
            </span>
          )}
          {idx > 0 && (
            <button type="button" className="pill text" onClick={() => go(STEPS[idx - 1]!)}>
              Back
            </button>
          )}
          {step === 'export' ? (
            <button type="button" className="pill primary" onClick={() => go('import')}>
              I have my files
            </button>
          ) : step !== 'account' ? (
            <button
              type="button"
              className="pill primary"
              disabled={!job || !hasItems}
              title={job && !hasItems ? 'Add watch history or search history first' : undefined}
              onClick={async () => {
                await saveName();
                go(STEPS[idx + 1]!);
              }}
            >
              Next
            </button>
          ) : (
            <button
              type="button"
              className="pill primary"
              disabled={busy || !job?.confirmed || !toReplay}
              title={!job?.confirmed ? 'Confirm the account first' : undefined}
              onClick={() =>
                run(async () => {
                  await post(`/api/jobs/${job!.id}/start`);
                  navigate(`/m/${job!.id}`);
                })
              }
            >
              Start migration
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
