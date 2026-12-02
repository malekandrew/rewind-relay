// Chrome itself (PLAN §8): which profile it runs, switching profiles, quick screenshots, and
// the account checks for the dashboard's Account step.
//
// supervisord launches Chrome (docker/chrome.sh). The service never starts Chrome itself: to
// switch profiles it writes the wanted profile to a file and closes Chrome; supervisord starts
// it again and chrome.sh picks the new profile up.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import CDP from 'chrome-remote-interface';
import { abortableSleep, identityKey } from '../engine/runner.js';
import { connect, type BrowserDriver } from './driver.js';
import * as P from './page.js';

export interface CdpAddr {
  host: string;
  port: number;
}

/** Written by chrome.sh: the profile Chrome was started with. */
const ACTIVE_FILE = () => process.env.RR_CHROME_ACTIVE_FILE ?? '/tmp/rr-chrome-profile';
/** Read by chrome.sh: the profile to start with next. */
const WANTED_FILE = () => process.env.RR_CHROME_PROFILE_FILE ?? '/data/chrome-profile';

export const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** True inside the container, where the service may restart Chrome. */
export const canSwitchProfiles = () => process.env.RR_MANAGE_CHROME === '1';

export function activeProfile(): string | null {
  try {
    return readFileSync(ACTIVE_FILE(), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

export async function chromeUp(cdp: CdpAddr): Promise<{ up: boolean; version?: string }> {
  try {
    const v = (await CDP.Version(cdp)) as unknown as Record<string, string>;
    return { up: true, version: v.Browser ?? '' };
  } catch {
    return { up: false };
  }
}

/**
 * Make Chrome run `profile`. Restarts Chrome (through supervisord) only when it runs another
 * one. Outside the container this only checks, since nothing can restart Chrome there.
 */
export async function ensureProfile(cdp: CdpAddr, profile: string, log: (m: string) => void = () => {}): Promise<void> {
  if (!PROFILE_RE.test(profile)) throw new Error(`bad profile name "${profile}"`);
  const current = activeProfile();
  if (current === profile || (!current && !canSwitchProfiles())) return;
  if (!canSwitchProfiles()) throw new Error(`Chrome runs profile "${current}", this migration uses "${profile}"`);

  writeFileSync(WANTED_FILE(), profile + '\n');
  log(`switching Chrome to profile "${profile}" (was "${current ?? 'none'}")`);
  try {
    const v = (await CDP.Version(cdp)) as unknown as { webSocketDebuggerUrl: string };
    const b = await CDP({ ...cdp, target: v.webSocketDebuggerUrl });
    await b.send('Browser.close').catch(() => undefined);
    await b.close().catch(() => undefined);
  } catch {
    /* not running: supervisord starts it with the new profile */
  }
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await abortableSleep(1_000);
    if (activeProfile() === profile && (await chromeUp(cdp)).up) {
      await abortableSleep(1_500); // let the first tab open
      return;
    }
  }
  throw new Error(`Chrome did not come back with profile "${profile}" within 60 s`);
}

/** Profiles on disk (folders under /data/profiles). */
export function listProfiles(dir = process.env.RR_PROFILES_DIR ?? '/data/profiles'): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => PROFILE_RE.test(n) && statSync(`${dir}/${n}`).isDirectory())
    .sort();
}

/**
 * A JPEG of the tab Chrome shows, over a short-lived second DevTools connection that enables
 * nothing (so it doesn't disturb the runner's connection).
 */
export async function screenshotJpeg(cdp: CdpAddr, quality = 60): Promise<Buffer> {
  const targets = await CDP.List(cdp);
  const t = targets.find((x) => x.type === 'page' && !x.url.startsWith('devtools://'));
  if (!t) throw new Error('Chrome has no open tab');
  const c = await CDP({ ...cdp, target: t.id });
  try {
    const { data } = await c.Page.captureScreenshot({ format: 'jpeg', quality });
    return Buffer.from(data, 'base64');
  } finally {
    await c.close().catch(() => undefined);
  }
}

export interface AccountCheck {
  signedIn: boolean;
  /** The guard's key for this account (runner.identityKey). */
  identityKey: string | null;
  email: string | null;
  channelName: string | null;
  /** Brand account / channel acting on behalf of the Google account. */
  brand: boolean;
  avatarUrl: string | null;
  /** Watch history on? null = couldn't tell. */
  history: 'on' | 'off' | null;
}

/** Reads who is signed in, and whether watch history is on. Navigates the tab. */
export async function checkAccount(cdp: CdpAddr): Promise<AccountCheck> {
  const d: BrowserDriver = await connect(cdp);
  try {
    await d.navigate('https://www.youtube.com/account');
    const id = await d.evaluate<P.Identity>(P.IDENTITY);
    if (!id.loggedIn)
      return { signedIn: false, identityKey: null, email: null, channelName: null, brand: false, avatarUrl: null, history: null };
    const acct = await d.evaluate<P.AccountPage>(P.ACCOUNT_PAGE);
    const avatarUrl = await d.evaluate<string | null>(P.AVATAR_URL);
    await d.navigate('https://www.youtube.com/feed/history');
    const history = await d.evaluate<'on' | 'off' | null>(P.HISTORY_STATE);
    await d.navigate('https://www.youtube.com/').catch(() => undefined);
    return {
      signedIn: true,
      identityKey: identityKey(id),
      email: acct.email,
      channelName: acct.channelName,
      brand: !!id.delegatedSessionId,
      avatarUrl,
      history,
    };
  } finally {
    await d.close();
  }
}
