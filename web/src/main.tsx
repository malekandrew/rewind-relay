import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import '@fontsource/google-sans-code/400.css';
import '@fontsource/google-sans-code/500.css';
import './styles.css';

import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { setOnUnauthorized } from './api';
import { Spinner } from './components/Shell';
import { StreamProvider, ToastProvider, useLocation } from './lib';
import { Dashboard } from './pages/Dashboard';
import { Entries } from './pages/Entries';
import { checkSession, Home, Login, System } from './pages/Home';
import { BrowserPage, LogPage, RulesPage } from './pages/JobPages';
import { NewMigration, type Step } from './pages/NewMigration';

function Routes() {
  const { path } = useLocation();
  let m: RegExpMatchArray | null;
  if (path === '/') return <Home />;
  if (path === '/system') return <System />;
  if (path === '/new') return <NewMigration id={null} step={null} />;
  if ((m = path.match(/^\/new\/(export|import)$/))) return <NewMigration id={null} step={m[1] as Step} />;
  if ((m = path.match(/^\/new\/(\d+)\/(export|import|rules|account)$/)))
    return <NewMigration key={m[1]} id={Number(m[1])} step={m[2] as Step} />;
  if ((m = path.match(/^\/m\/(\d+)(?:\/(entries|rules|browser|log))?$/))) {
    const id = Number(m[1]);
    switch (m[2]) {
      case 'entries':
        return <Entries key={id} id={id} />;
      case 'rules':
        return <RulesPage key={id} id={id} />;
      case 'browser':
        return <BrowserPage key={id} id={id} />;
      case 'log':
        return <LogPage key={id} id={id} />;
      default:
        return <Dashboard key={id} id={id} />;
    }
  }
  return (
    <div className="center-page">
      <div className="card" style={{ flex: 'none' }}>
        <h1>Page not found</h1>
        <a href="/">Go to migrations</a>
      </div>
    </div>
  );
}

function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  useEffect(() => {
    setOnUnauthorized(() => setAuthed(false));
    checkSession().then(setAuthed, () => setAuthed(false));
  }, []);
  if (authed === null) return <Spinner />;
  if (!authed) return <Login onDone={() => setAuthed(true)} />;
  return (
    <StreamProvider>
      <Routes />
    </StreamProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
