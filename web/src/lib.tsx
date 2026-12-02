// Small app plumbing: a history-API router, the live-update stream, data hooks, toasts.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { get, type Overview, type Push } from './api';

// ---- router ----------------------------------------------------------------------

const listeners = new Set<() => void>();
export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  window.scrollTo(0, 0);
  listeners.forEach((l) => l());
}
window.addEventListener('popstate', () => listeners.forEach((l) => l()));

export function useLocation() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return { path: location.pathname, query: new URLSearchParams(location.search) };
}

export function Link({ to, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  return (
    <a
      href={to}
      {...rest}
      onClick={(e) => {
        rest.onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
      }}
    />
  );
}

// ---- live updates (SSE) ------------------------------------------------------------

type PushListener = (p: Push) => void;
const StreamCtx = createContext<{ subscribe: (fn: PushListener) => () => void; connected: boolean }>({
  subscribe: () => () => {},
  connected: false,
});

export function StreamProvider({ children }: { children: ReactNode }) {
  const subs = useRef(new Set<PushListener>());
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.onopen = () => {
      setConnected(true);
      // Anything may have changed while disconnected.
      subs.current.forEach((fn) => fn({ type: 'job', jobId: -1 }));
    };
    es.onerror = () => setConnected(false);
    es.onmessage = (m) => {
      const p = JSON.parse(m.data) as Push;
      subs.current.forEach((fn) => fn(p));
    };
    return () => es.close();
  }, []);
  const subscribe = useCallback((fn: PushListener) => {
    subs.current.add(fn);
    return () => void subs.current.delete(fn);
  }, []);
  return <StreamCtx.Provider value={{ subscribe, connected }}>{children}</StreamCtx.Provider>;
}

export const useStream = () => useContext(StreamCtx);

export function usePush(fn: PushListener) {
  const { subscribe } = useStream();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => subscribe((p) => ref.current(p)), [subscribe]);
}

/**
 * Fetch `url`, and fetch again (at most every `throttleMs`) whenever a push matches.
 * `jobId` -1 in a push means "refresh everything".
 */
export function useLive<T>(url: string | null, matches: (p: Push) => boolean, throttleMs = 1000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const last = useRef(0);
  const timer = useRef<number | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;

  const load = useCallback(async () => {
    const u = urlRef.current;
    if (!u) return;
    last.current = Date.now();
    try {
      const d = await get<T>(u);
      if (urlRef.current === u) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    setData(null);
    void load();
  }, [url, load]);

  usePush((p) => {
    if (!(p.type === 'job' && p.jobId === -1) && !matches(p)) return;
    if (p.type === 'step') return;
    const wait = Math.max(0, throttleMs - (Date.now() - last.current));
    if (timer.current !== null) return;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void load();
    }, wait);
  });

  return { data, error, reload: load, setData };
}

export const useJob = (id: number) =>
  useLive<Overview>(`/api/jobs/${id}`, (p) => p.jobId === id);

// ---- toasts ---------------------------------------------------------------------

const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null);
  const t = useRef<number | null>(null);
  const show = useCallback((m: string) => {
    setMsg(m);
    if (t.current) clearTimeout(t.current);
    t.current = window.setTimeout(() => setMsg(null), 4000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {msg && (
        <div className="toast" role="status">
          {msg}
        </div>
      )}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/** Run an async action, showing its error as a toast. Returns [run, busy]. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        if (ok) toast(ok);
        return r;
      } catch (e) {
        toast((e as Error).message);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return [run, busy] as const;
}

export function useInterval(fn: () => void, ms: number | null) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (ms === null) return;
    const t = setInterval(() => ref.current(), ms);
    return () => clearInterval(t);
  }, [ms]);
}
