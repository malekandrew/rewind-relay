export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Poll `fn` until it returns a truthy value or `timeoutMs` passes. */
export async function waitFor<T>(
  what: string,
  fn: () => Promise<T>,
  timeoutMs: number,
  intervalMs = 250,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(intervalMs);
  }
}

export type Logger = (msg: string) => void;

/** Smoke tests only: RR_ALLOW_SIGNED_OUT=1 lets handlers run without a signed-in account. */
export const allowSignedOut = () => process.env.RR_ALLOW_SIGNED_OUT === '1';
