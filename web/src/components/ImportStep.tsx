// Step 2 · Import (S-Import, PLAN §12.5): name, Takeout files, "What we found" and the checklist of
// supported files. A Takeout .zip is opened in the browser and only the files Rewind Relay reads
// are uploaded (history JSON, and the subscriptions / music library CSVs, recognised by content).

import { Unzip, UnzipInflate } from 'fflate';
import { useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, del, uploadWithProgress, type ImportRow, type Overview } from '../api';
import { fmt, monthYear } from '../format';
import { Icon } from '../icons';
import { useToast } from '../lib';
import { csvKindOf, FILES, filesPresent } from '../takeout';
import { ExportGuide } from './ExportStep';

const MB = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
/** History files inside a Takeout zip (folder and file names vary by language). */
const HISTORY_PATH = /(histor|verlauf|cronolog|geschiedenis|historik)/i;

async function historyFilesFromZip(file: File, onRead: (bytes: number) => void): Promise<{ name: string; data: Uint8Array; html: boolean }[]> {
  const found: { name: string; data: Uint8Array; html: boolean }[] = [];
  const pending: Promise<void>[] = [];
  const uz = new Unzip((f) => {
    const base = f.name.split('/').pop() ?? f.name;
    const isJson = /\.json$/i.test(base);
    const isHtml = /\.html?$/i.test(base);
    // CSVs are small; which ones we read is decided by their header row once unpacked.
    const isCsv = /\.csv$/i.test(base);
    if (!isCsv && (!(isJson || isHtml) || !HISTORY_PATH.test(f.name))) return;
    pending.push(
      new Promise((resolve, reject) => {
        const chunks: Uint8Array[] = [];
        f.ondata = (err, chunk, final) => {
          if (err) return reject(err);
          chunks.push(chunk);
          if (!final) return;
          const data = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
          let o = 0;
          for (const c of chunks) {
            data.set(c, o);
            o += c.length;
          }
          if (isCsv) {
            const first = new TextDecoder().decode(data.subarray(0, 400)).split(/\r?\n/)[0] ?? '';
            if (csvKindOf(first)) found.push({ name: base, data, html: false });
          } else found.push({ name: base, data, html: isHtml });
          resolve();
        };
        f.start();
      }),
    );
  });
  uz.register(UnzipInflate);
  const reader = file.stream().getReader();
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      uz.push(new Uint8Array(0), true);
      break;
    }
    uz.push(value);
    read += value.length;
    onRead(read);
  }
  await Promise.all(pending);
  return found;
}

interface Progress {
  file: string;
  stage: string;
  frac: number | null;
  /** e.g. "2 of 3 files" */
  of?: string;
}

// Progress lives outside the component: adding the first file creates the draft, which changes
// the URL (/new → /new/<id>/import) and mounts a new ImportStep while the upload carries on in
// the old one. Both read the same store, so the progress stays on screen.
const store = { v: null as Progress | null, sizes: {} as Record<string, number>, subs: new Set<() => void>() };
function setProgress(v: Progress | null) {
  store.v = v;
  store.subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  store.subs.add(f);
  return () => store.subs.delete(f);
};
const useProgress = () => useSyncExternalStore(subscribe, () => store.v);

function ProgressRow({ p }: { p: Progress }) {
  return (
    <div className="file working" role="status" aria-live="polite">
      <span className="spinner" />
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="num ellipsis">{p.file}</span>
        <span className="xs muted">
          {p.stage}
          {p.frac !== null ? ` · ${Math.floor(p.frac * 100)}%` : ''}
          {p.of ? ` · ${p.of}` : ''}
        </span>
        <div className={`pbar ${p.frac === null ? 'indet' : ''}`}>
          <div style={p.frac === null ? undefined : { width: `${Math.max(2, p.frac * 100)}%` }} />
        </div>
      </div>
    </div>
  );
}

export function ImportStep({
  job,
  onCreate,
  onChanged,
  name,
  setName,
}: {
  job: Overview | null;
  /** Creates the draft the first time files are added. */
  onCreate: () => Promise<Overview | null>;
  onChanged: (o: Overview) => void;
  name: string;
  setName: (n: string) => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  /** What's happening right now: file name, stage, and a fraction (null = can't measure). */
  const busy = useProgress();
  const setBusy = setProgress;
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const sizes = store.sizes;

  const add = async (files: File[]) => {
    if (!files.length) return;
    let j: Overview | null = job ?? (await onCreate());
    if (!j) return;
    const jobId = j.id;
    try {
      for (const file of files) {
        let parts: { name: string; data: Blob | Uint8Array; size: number }[];
        if (/\.zip$/i.test(file.name)) {
          const of = files.length > 1 ? `${files.indexOf(file) + 1} of ${files.length} files` : undefined;
          setBusy({ file: file.name, stage: `Looking for your files in the zip (${MB(file.size)})`, frac: 0, of });
          let last = 0;
          const inZip = await historyFilesFromZip(file, (n) => {
            const now = performance.now();
            if (now - last < 100) return;
            last = now;
            setBusy({ file: file.name, stage: `Looking for your files in the zip (${MB(file.size)})`, frac: n / file.size, of });
          });
          const json = inZip.filter((f) => !f.html);
          if (!json.length) {
            toast(
              inZip.length
                ? 'This Takeout has the history as HTML. Export again with the history format set to JSON.'
                : `No watch history, search history, subscriptions or music library found in ${file.name}.`,
            );
            continue;
          }
          parts = json.map((f) => ({ name: f.name, data: f.data, size: f.data.length }));
        } else parts = [{ name: file.name, data: file, size: file.size }];

        for (const p of parts) {
          const of = parts.length > 1 ? `${parts.indexOf(p) + 1} of ${parts.length} files` : files.length > 1 ? `${files.indexOf(file) + 1} of ${files.length} files` : undefined;
          setBusy({ file: p.name, stage: `Uploading ${MB(p.size)}`, frac: 0, of });
          const qs = new URLSearchParams({ filename: p.name });
          if (since) qs.set('since', new Date(since).toISOString());
          if (until) qs.set('until', new Date(until).toISOString());
          const r = await uploadWithProgress<{ result: { duplicateFile: boolean; added: number }; job: Overview }>(
            `/api/jobs/${jobId}/imports?${qs}`,
            p.data instanceof Blob ? p.data : new Blob([p.data as BlobPart]),
            (sent, total) => setBusy({ file: p.name, stage: `Uploading ${MB(p.size)}`, frac: sent / total, of }),
            () =>
              setBusy({
                file: p.name,
                stage: /\.csv$/i.test(p.name) ? 'Placing them on your history timeline' : 'Checking entries (ads, repeats, removed videos)',
                frac: null,
                of,
              }),
          );
          store.sizes[p.name] = p.size;
          if (r.result.duplicateFile) toast(`${p.name} was already added`);
          j = r.job;
          onChanged(r.job);
        }
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.message : `Upload failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (imp: ImportRow) => {
    if (!job) return;
    try {
      onChanged(await del<Overview>(`/api/jobs/${job.id}/imports/${imp.id}`));
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const imports = job?.imports ?? [];
  const [guide, setGuide] = useState(false);
  return (
    <div className="dialog-body">
      <div className="dialog-main">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ fontSize: 22, lineHeight: '28px' }}>Takeout files</h2>
          <button type="button" className="linkish small" aria-expanded={guide} onClick={() => setGuide(!guide)}>
            {guide ? 'Hide the guide' : 'How do I get these?'}
          </button>
        </div>
        {guide && (
          <div className="note-box" style={{ color: 'inherit', padding: '16px 18px' }}>
            <ExportGuide compact />
          </div>
        )}
        <div className="fld" style={{ flex: 'none' }}>
          <label htmlFor="mname">Migration name (required)</label>
          <input id="mname" type="text" maxLength={100} placeholder="Old account → New account" value={name} onChange={(e) => setName(e.target.value)} />
          <span className="num xs muted" style={{ alignSelf: 'flex-end' }}>
            {name.length}/100
          </span>
        </div>

        {(imports.length > 0 || busy) && (
          <div className="files">
            {busy && <ProgressRow p={busy} />}
            {imports.map((imp) => (
              <div className="file" key={imp.id}>
                <Icon name="file" color="#AAAAAA" />
                <div className="col grow">
                  <span className="num ellipsis">{imp.filename}</span>
                  <span className="xs muted">
                    {sizes[imp.filename] ? `${MB(sizes[imp.filename]!)} · ` : ''}
                    {fmt(Number(imp.counts.kept ?? 0))} {imp.kind === 'subscriptions' ? 'channels' : imp.kind === 'music_library' ? 'songs' : 'entries'}
                    {imp.counts.first ? ` · ${monthYear(String(imp.counts.first))} → ${monthYear(String(imp.counts.last))}` : ''}
                    {Number(imp.counts.invalid) ? ` · ${fmt(Number(imp.counts.invalid))} unreadable` : ''}
                  </span>
                </div>
                <button type="button" className="pill text" onClick={() => remove(imp)}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}

        <div
          className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            if (!busy) void add([...e.dataTransfer.files]);
          }}
        >
          <span className="drop-icon">
            <Icon name="upload" size={48} color="#AAAAAA" />
          </span>
          {busy ? (
            <span className="small muted">Adding files… you can keep this page open while they’re checked.</span>
          ) : (
            <>
              <span style={{ fontSize: 15 }}>Drag and drop Takeout files to add them</span>
              <span className="small muted">The whole Takeout .zip, or watch-history.json, search-history.json, subscriptions.csv, music library songs.csv</span>
            </>
          )}
          <input
            ref={input}
            type="file"
            multiple
            accept=".json,.csv,.zip,application/json,text/csv,application/zip"
            hidden
            onChange={(e) => {
              void add([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
          <button type="button" className="pill primary" disabled={!!busy || !name.trim()} onClick={() => input.current?.click()}>
            Select files
          </button>
          {!name.trim() && <span className="xs muted">Name the migration first.</span>}
        </div>

        <details>
          <summary className="small muted" style={{ cursor: 'pointer' }}>
            Only import part of your history (for a trial run)
          </summary>
          <div className="row" style={{ marginTop: 12 }}>
            <div className="fld">
              <label htmlFor="since">From (optional)</label>
              <input id="since" type="date" value={since} onChange={(e) => setSince(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="until">Until, not including (optional)</label>
              <input id="until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
            </div>
          </div>
          <p className="xs muted">Applies to files you add after setting it.</p>
        </details>
      </div>
      <Found imports={imports} />
    </div>
  );
}

function Found({ imports }: { imports: ImportRow[] }) {
  const sum = (kinds: string[], k: string) => imports.filter((i) => kinds.includes(i.kind)).reduce((n, i) => n + Number(i.counts[k] ?? 0), 0);
  const W = ['watch', 'mixed'];
  const S = ['search', 'mixed'];
  const Line = ({ label, n, dim }: { label: string; n: number; dim?: boolean }) =>
    n ? (
      <div className="li plain" style={dim ? { color: '#AAAAAA' } : undefined}>
        <span>{label}</span>
        <span className="num">{fmt(n)}</span>
      </div>
    ) : null;
  const have = filesPresent(imports);
  const Head = ({ label, n }: { label: string; n: number }) => (
    <div className="li plain" style={{ borderTop: 0, fontWeight: 500 }}>
      <span>{label}</span>
      <span className="num">{fmt(n)}</span>
    </div>
  );
  return (
    <aside className="dialog-side" aria-label="What we found">
      <h2 style={{ fontSize: 16 }}>What we found</h2>
      {!imports.length && <span className="small muted">Add your Takeout files to see what’s in them.</span>}
      {have.has('watch') && (
        <div>
          <Head label="Watch history" n={sum(W, 'kept')} />
          <Line label="YouTube videos" n={sum(W, 'watch')} />
          <Line label="YouTube Music" n={sum(W, 'watch:music')} />
          <Line label="Community posts" n={sum(W, 'post')} />
          <Line label="Removed / private · skipped" n={sum(W, 'auto:removed')} dim />
          <Line label="Ads · skipped" n={sum(W, 'auto:ad')} dim />
          <Line label="Other · skipped" n={sum(W, 'auto:other')} dim />
        </div>
      )}
      {have.has('search') && (
        <div>
          <Head label="Search history" n={sum(S, 'kept')} />
          <Line label="YouTube searches" n={sum(S, 'search')} />
          <Line label="Music searches" n={sum(S, 'search:music')} />
          <Line label="Ads · skipped" n={sum(S, 'auto:ad')} dim />
          <Line label="“Ask YouTube” · ignored" n={sum(S, 'auto:ask_youtube')} dim />
          <Line label="Other · skipped" n={sum(S, 'auto:other')} dim />
        </div>
      )}
      {have.has('subscriptions') && <Head label="Channel subscriptions" n={sum(['subscriptions'], 'kept')} />}
      {have.has('music_library') && <Head label="YouTube Music library songs" n={sum(['music_library'], 'kept')} />}

      <div className="col" style={{ gap: 4 }}>
        <span className="xs muted">Files</span>
        <div className="checklist">
          {FILES.map((f) => {
            const ok = have.has(f.key);
            return (
              <div className="ck-row small" key={f.key}>
                <Icon name={ok ? 'check' : 'file'} size={18} color={ok ? '#2BA640' : '#717171'} />
                <span className={`num ellipsis grow ${ok ? '' : 'muted'}`}>{f.file}</span>
                <span className="xs muted" style={{ whiteSpace: 'nowrap' }}>
                  {ok ? 'uploaded' : f.required ? 'not uploaded' : 'not uploaded (optional)'}
                </span>
              </div>
            );
          })}
        </div>
        <span className="xs muted">Watch history or search history is needed to continue. The rest can be added later from Rules.</span>
      </div>
    </aside>
  );
}
