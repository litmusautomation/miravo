/** Exponential backoff retry and poll utilities for le-setup. */

export interface RetryOptions {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs: number;
  label: string;
}

export interface PollOptions {
  intervalMs: number;
  timeoutMs: number;
  label: string;
}

/**
 * Error that should NOT be retried — propagates immediately.
 * Use for permanent failures like invalid configuration.
 */
export class FatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalError";
  }
}

/**
 * Retry an async function with exponential backoff.
 *
 * The function is called up to `maxAttempts` times. Between attempts the delay
 * doubles (capped at `maxDelayMs`). FatalError is never retried.
 * If all attempts fail the last error is re-thrown.
 */
export async function retry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions,
): Promise<T> {
  let lastError: unknown;
  let delay = opts.initialDelayMs;

  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (err instanceof FatalError) throw err;

      lastError = err;
      if (attempt === opts.maxAttempts) break;

      const msg = err instanceof Error ? err.message : String(err);
      const jittered = Math.round(delay * (0.8 + Math.random() * 0.4));
      log(
        opts.label,
        `attempt ${attempt}/${opts.maxAttempts} failed: ${msg} — retrying in ${jittered}ms`,
      );
      await sleep(jittered);
      delay = Math.min(delay * 2, opts.maxDelayMs);
    }
  }
  log(opts.label, `all ${opts.maxAttempts} attempts exhausted`);
  throw lastError;
}

/**
 * Poll a condition function until it returns a truthy value.
 *
 * Returns the first truthy result. Throws after `timeoutMs` if the condition
 * never resolves.
 */
export async function poll<T>(
  condition: () => Promise<T | null | undefined | false>,
  opts: PollOptions,
): Promise<T> {
  const deadline = Date.now() + opts.timeoutMs;

  for (;;) {
    const result = await condition();
    if (result) return result;

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(opts.intervalMs, remaining));
  }

  throw new Error(`${opts.label}: timed out after ${opts.timeoutMs}ms`);
}

/** Structured JSON log line. */
export function log(phase: string, message: string, extra?: Record<string, unknown>): void {
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    phase,
    msg: message,
  };
  if (extra) Object.assign(entry, extra);
  console.log(JSON.stringify(entry));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
