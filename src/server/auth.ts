// Dashboard auth (PLAN §7): one password from the environment, then a signed session cookie.
// No user accounts. The signing key lives on the data volume, so sessions survive restarts;
// deleting it signs everyone out.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const COOKIE = 'rr_session';
const MAX_AGE_S = 30 * 24 * 3600;

export class Auth {
  private key: Buffer;

  constructor(
    private password: string,
    keyFile?: string,
  ) {
    if (!password) throw new Error('a dashboard password is required (RR_PASSWORD)');
    this.key = loadKey(keyFile);
  }

  checkPassword(given: unknown): boolean {
    if (typeof given !== 'string') return false;
    const a = createHmac('sha256', this.key).update(given).digest();
    const b = createHmac('sha256', this.key).update(this.password).digest();
    return timingSafeEqual(a, b);
  }

  /** A Set-Cookie value for a new session. */
  issue(secure: boolean, nowMs = Date.now()): string {
    const exp = Math.floor(nowMs / 1000) + MAX_AGE_S;
    const token = `${exp}.${this.sign(String(exp))}`;
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE_S}${secure ? '; Secure' : ''}`;
  }

  static clear(): string {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }

  /** Is the Cookie header carrying a valid, unexpired session? */
  verify(cookieHeader: string | undefined, nowMs = Date.now()): boolean {
    const token = parseCookies(cookieHeader)[COOKIE];
    if (!token) return false;
    const [exp, sig] = token.split('.');
    if (!exp || !sig || !/^\d+$/.test(exp)) return false;
    const want = Buffer.from(this.sign(exp));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
    return Number(exp) * 1000 > nowMs;
  }

  private sign(v: string) {
    return createHmac('sha256', this.key).update(v).digest('base64url');
  }
}

function loadKey(file?: string): Buffer {
  if (!file) return randomBytes(32);
  if (existsSync(file)) {
    const k = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
    if (k.length >= 32) return k;
  }
  const k = randomBytes(32);
  writeFileSync(file, k.toString('base64'), { mode: 0o600 });
  return k;
}

export function parseCookies(h: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (h ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
