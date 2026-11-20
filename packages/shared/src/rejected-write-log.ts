/** Window for per-target summary lines after the first rejection. */
const SUMMARY_WINDOW_MS = 10_000;
/** Distinct targets tracked per adapter; further targets share one bucket. */
const MAX_TRACKED_TARGETS = 1000;
const OVERFLOW_TARGET = "other targets";

interface RejectedWriteLogOptions {
  /** Adapter label used in log lines, e.g. "OPC UA". */
  readonly adapter: string;
  /** Receives each log line at warn level. */
  readonly warn: (message: string) => void;
  readonly windowMs?: number;
}

/**
 * Counts rejected client writes and rate-limits their logging.
 * The first rejection per target logs immediately with its detail. Further rejections
 * of that target fold into one summary line per window.
 */
class RejectedWriteLog {
  readonly #adapter: string;
  readonly #warn: (message: string) => void;
  readonly #windowMs: number;
  readonly #suppressed = new Map<string, number>();
  readonly #seen = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #total = 0;

  constructor(options: RejectedWriteLogOptions) {
    this.#adapter = options.adapter;
    this.#warn = options.warn;
    this.#windowMs = options.windowMs ?? SUMMARY_WINDOW_MS;
  }

  get total(): number {
    return this.#total;
  }

  /** Record one rejected write. `target` is "asset.member" (or an address); `detail` explains why. */
  record(target: string, detail: string): void {
    this.#total++;
    const key =
      this.#seen.has(target) || this.#seen.size < MAX_TRACKED_TARGETS ? target : OVERFLOW_TARGET;
    if (!this.#seen.has(key)) {
      this.#seen.add(key);
      this.#warn(`${this.#adapter}: rejected write to ${key}: ${detail}`);
      return;
    }
    this.#suppressed.set(key, (this.#suppressed.get(key) ?? 0) + 1);
    if (this.#timer === null) {
      this.#timer = setTimeout(() => this.#flush(), this.#windowMs);
      // Runtimes return a Timeout object; unref keeps a pending summary from holding the process open.
      (this.#timer as unknown as { unref?: () => void }).unref?.();
    }
  }

  /** Clear counts and pending summaries (adapter restart). */
  reset(): void {
    this.#clearTimer();
    this.#suppressed.clear();
    this.#seen.clear();
    this.#total = 0;
  }

  /** Emit pending summaries and stop the timer (adapter stop). */
  dispose(): void {
    this.#clearTimer();
    this.#flush();
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #flush(): void {
    this.#timer = null;
    for (const [target, count] of this.#suppressed) {
      this.#warn(
        `${this.#adapter}: ${count} more rejected writes to ${target} in the last ${this.#windowMs / 1000} s`,
      );
    }
    this.#suppressed.clear();
  }
}

export { RejectedWriteLog };
