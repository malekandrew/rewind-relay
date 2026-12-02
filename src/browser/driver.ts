// A thin wrapper over the DevTools Protocol (PLAN §2). Only the handful of commands the
// engine needs, so we can swap the transport later without touching the handlers.
//
// Deliberately NOT enabled: the Runtime domain (Runtime.enable is a well-known automation
// tell). Runtime.evaluate works without it.

import CDP from 'chrome-remote-interface';

export interface NetRecord {
  requestId: string;
  url: string;
  method: string;
  resourceType: string | undefined;
  status: number | undefined;
  /** True once the request finished without a network error. */
  finished: boolean;
  errorText: string | undefined;
}

export interface BrowserDriver {
  /** Navigate the tab and wait for its load event. */
  navigate(url: string, timeoutMs?: number): Promise<void>;
  /** Run an expression in the page (promises are awaited) and return its JSON value. */
  evaluate<T>(expression: string): Promise<T>;
  /** PNG of the current viewport. */
  screenshot(): Promise<Buffer>;
  /** A real (trusted) left click at viewport CSS-pixel coordinates. */
  clickAt(x: number, y: number): Promise<void>;
  /** A real (trusted) mouse move to viewport CSS-pixel coordinates. */
  mouseMove(x: number, y: number): Promise<void>;
  /** Called for every request once it has finished or failed. Returns an unsubscribe fn. */
  onRequestDone(cb: (r: NetRecord) => void): () => void;
  /** False once the DevTools connection dropped (Chrome crashed or restarted). */
  isConnected(): boolean;
  close(): Promise<void>;
}

export interface ConnectOptions {
  host?: string;
  port?: number;
}

export async function browserVersion(opts: ConnectOptions = {}): Promise<Record<string, string>> {
  return (await CDP.Version({ host: opts.host ?? '127.0.0.1', port: opts.port ?? 9222 })) as unknown as Record<
    string,
    string
  >;
}

export async function connect(opts: ConnectOptions = {}): Promise<BrowserDriver> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 9222;

  // Attach to the first real tab; open one if Chrome has none.
  const targets = await CDP.List({ host, port });
  let target = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!target) target = await CDP.New({ host, port });

  const client = await CDP({ host, port, target: target.id });
  await client.Page.enable();
  await client.Network.enable({});
  await client.Page.bringToFront();

  let connected = true;
  client.on('disconnect', () => {
    connected = false;
  });

  const inflight = new Map<string, NetRecord>();
  const listeners = new Set<(r: NetRecord) => void>();
  const emit = (r: NetRecord) => {
    inflight.delete(r.requestId);
    for (const cb of listeners) cb(r);
  };

  client.on('Network.requestWillBeSent', (p) => {
    inflight.set(p.requestId, {
      requestId: p.requestId,
      url: p.request.url,
      method: p.request.method,
      resourceType: p.type,
      status: undefined,
      finished: false,
      errorText: undefined,
    });
  });
  client.on('Network.responseReceived', (p) => {
    const r = inflight.get(p.requestId);
    if (r) r.status = p.response.status;
  });
  client.on('Network.loadingFinished', (p) => {
    const r = inflight.get(p.requestId);
    if (r) emit({ ...r, finished: true });
  });
  client.on('Network.loadingFailed', (p) => {
    const r = inflight.get(p.requestId);
    if (r) emit({ ...r, finished: false, errorText: p.errorText });
  });

  return {
    async navigate(url, timeoutMs = 30_000) {
      const loaded = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`load timeout after ${timeoutMs} ms: ${url}`)), timeoutMs);
        // Called without a handler, this resolves on the next load event.
        client.Page.loadEventFired().then(() => {
          clearTimeout(timer);
          resolve();
        }, reject);
      });
      const res = await client.Page.navigate({ url });
      if (res.errorText) throw new Error(`navigate failed: ${res.errorText}`);
      await loaded;
    },

    async evaluate<T>(expression: string): Promise<T> {
      const res = await client.Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) {
        const d = res.exceptionDetails;
        throw new Error(`page script error: ${d.exception?.description ?? d.text}`);
      }
      return res.result.value as T;
    },

    async mouseMove(x, y) {
      await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    },

    async clickAt(x, y) {
      const base = { x, y, button: 'left' as const, clickCount: 1 };
      await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
      await new Promise((r) => setTimeout(r, 60 + Math.random() * 120));
      await client.Input.dispatchMouseEvent({ type: 'mousePressed', ...base });
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 80));
      await client.Input.dispatchMouseEvent({ type: 'mouseReleased', ...base });
    },

    async screenshot() {
      const { data } = await client.Page.captureScreenshot({ format: 'png' });
      return Buffer.from(data, 'base64');
    },

    onRequestDone(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    isConnected: () => connected,

    async close() {
      if (connected) await client.close();
    },
  };
}
