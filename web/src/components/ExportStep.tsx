// Step 1 · Export (PLAN §12.5): how to get the Takeout files, before asking for them, so the user
// can choose what to export. Also shown from the Import step ("How do I get these?").

import { Icon } from '../icons';
import { FILES } from '../takeout';

/** Every option under "All YouTube data included", what it holds and what we do with it. */
const OPTIONS: { option: string; contains: string; use: string; pick: string; strong?: boolean }[] = [
  {
    option: 'history',
    contains: 'Every video watched (YouTube and YouTube Music) and every search, with dates',
    use: 'Watch and search replay: the core of a migration',
    pick: 'Yes',
    strong: true,
  },
  {
    option: 'subscriptions',
    contains: 'The channels you’re subscribed to (no dates)',
    use: 'Subscribe, placed right after your first watch of each channel',
    pick: 'Recommended',
  },
  {
    option: 'music (library and uploads)',
    contains: 'Songs saved to your YouTube Music library, plus audio files you uploaded',
    use: '“Save to library”, placed right after each song’s first play. Uploads are ignored',
    pick: 'If you use YouTube Music',
  },
  {
    option: 'channel, comments, live chats, posts, videos, recordings, playlists, …',
    contains: 'Your own channel and what you published',
    use: 'Not used',
    pick: 'No (makes the export bigger)',
  },
];

const NOT_INCLUDED: [string, string][] = [
  ['Likes', 'Takeout has no list of liked videos or songs.'],
  ['Playlists and Watch later', 'not read yet.'],
  ['Dates of subscriptions and library saves', 'not in the files, so their place on the timeline is worked out from your history.'],
  ['Saved albums, followed artists', 'only library songs are exported (followed artists are usually channel subscriptions anyway).'],
  ['Dislikes, “Not interested”, notification bells', 'not exported.'],
];

export function ExportGuide({ compact }: { compact?: boolean }) {
  return (
    <div className="col guide" style={{ gap: 18 }}>
      {!compact && (
        <div className="col" style={{ gap: 4 }}>
          <h2 style={{ fontSize: 22, lineHeight: '28px' }}>Get your files from Google Takeout</h2>
          <span className="muted">Takes a few minutes to set up; Google emails you when the export is ready (minutes to hours).</span>
        </div>
      )}
      <ol className="guide-steps">
        <li>
          <span className="guide-n">1</span>
          <div className="col" style={{ gap: 4 }}>
            <span>
              Open{' '}
              <a href="https://takeout.google.com/" target="_blank" rel="noreferrer">
                Google Takeout
              </a>{' '}
              signed in to your <strong>old</strong> account.
            </span>
            <span className="small muted">Click “Deselect all”, then tick only <strong>YouTube and YouTube Music</strong>.</span>
          </div>
        </li>
        <li>
          <span className="guide-n">2</span>
          <div className="col" style={{ gap: 8, minWidth: 0 }}>
            <span>
              Click <strong>All YouTube data included</strong> and choose what to export:
            </span>
            <div className="guide-table" role="table" aria-label="Takeout options">
              <div className="gt-row gt-head" role="row">
                <span role="columnheader">Takeout option</span>
                <span role="columnheader">Contains</span>
                <span role="columnheader">In Rewind Relay</span>
                <span role="columnheader">Pick it?</span>
              </div>
              {OPTIONS.map((o) => (
                <div className="gt-row" role="row" key={o.option}>
                  <span role="cell" style={{ fontWeight: 500 }}>
                    {o.option}
                  </span>
                  <span role="cell" className="small">
                    {o.contains}
                  </span>
                  <span role="cell" className="small muted">
                    {o.use}
                  </span>
                  <span role="cell" className="small" style={o.strong ? { fontWeight: 500 } : undefined}>
                    <span className="phone-only muted">Pick it? </span>
                    {o.pick}
                  </span>
                </div>
              ))}
            </div>
            <details>
              <summary className="small muted" style={{ cursor: 'pointer' }}>
                Not included (Takeout doesn’t export these)
              </summary>
              <ul className="small muted" style={{ margin: '8px 0 0', paddingLeft: 20 }}>
                {NOT_INCLUDED.map(([a, b]) => (
                  <li key={a}>
                    <span style={{ color: '#fff' }}>{a}</span>: {b}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </li>
        <li>
          <span className="guide-n">3</span>
          <div className="col" style={{ gap: 4 }}>
            <span>
              Click <strong>Multiple formats</strong> and set <strong>history</strong> to <strong>JSON</strong>.
            </span>
            <span className="small muted">The default is HTML, which Rewind Relay can’t read. The other files stay CSV.</span>
          </div>
        </li>
        <li>
          <span className="guide-n">4</span>
          <div className="col" style={{ gap: 4 }}>
            <span>
              <strong>Create export</strong>, wait for Google’s email, download the .zip.
            </span>
            <span className="small muted">Add the whole .zip in the next step, or unzip it and add just the files under “Files Rewind Relay reads”.</span>
          </div>
        </li>
      </ol>
    </div>
  );
}

/** The files to look for, with their paths inside the zip. */
export function FilesToLookFor() {
  return (
    <aside className="dialog-side" aria-label="Files to look for">
      <h2 style={{ fontSize: 16 }}>Files Rewind Relay reads</h2>
      {FILES.map((f, i) => (
        <div key={f.key} className="col" style={{ gap: 2, ...(i > 0 && { borderTop: '1px solid var(--border)', paddingTop: 10 }) }}>
          <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
            <Icon name="file" size={18} color="#AAAAAA" />
            <span className="num" style={{ wordBreak: 'break-word' }}>{f.file}</span>
            <span className="xs muted" style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>
              {f.required ? 'history' : 'optional'}
            </span>
          </span>
          <span className="small muted">{f.what}</span>
          <span className="xs muted num" style={{ wordBreak: 'break-word' }}>
            {f.path}
          </span>
        </div>
      ))}
      <span className="xs muted">You need watch history or search history (or both). The rest is optional and can be added later.</span>
    </aside>
  );
}

export function ExportStep() {
  return (
    <div className="dialog-body">
      <div className="dialog-main">
        <ExportGuide />
      </div>
      <FilesToLookFor />
    </div>
  );
}
