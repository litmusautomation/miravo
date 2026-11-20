import { createOperationAbortError } from "./le-abort.ts";

export function formatThrownError(err: unknown): string {
  if (err instanceof AggregateError) {
    const inner = err.errors.map((e) => (e instanceof Error ? e.message : String(e)));
    const unique = [...new Set(inner.filter((m) => m.length > 0))];
    if (unique.length === 0) return err.message;
    if (unique.length === 1) return unique[0] ?? err.message;
    return `${unique.slice(0, 8).join("\n")}${unique.length > 8 ? `\n… +${unique.length - 8} more` : ""}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

export async function pMap<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  opts: {
    readonly concurrency: number;
    readonly stopOnError?: boolean;
    readonly signal?: AbortSignal;
  },
): Promise<R[]> {
  if (opts.signal?.aborted) throw createOperationAbortError();
  if (items.length === 0) return [];

  const stopOnError = opts.stopOnError ?? false;
  const concurrency = Math.max(1, Math.min(opts.concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let firstError: unknown;
  let hasError = false;
  const errors: { index: number; error: unknown }[] = [];

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      if (stopOnError && hasError) break;
      if (opts.signal?.aborted) break;
      const idx = nextIndex++;
      if (idx >= items.length) break;
      try {
        results[idx] = await fn(items[idx] as T, idx);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        if (stopOnError) break;
        errors.push({ index: idx, error: err });
      }
    }
  }

  const workers: Promise<void>[] = [];
  for (let i = 0; i < concurrency; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  if (opts.signal?.aborted) throw createOperationAbortError();
  if (stopOnError && hasError) throw firstError;
  if (errors.length > 0) {
    throw new AggregateError(
      errors.map((e) => e.error),
      `${errors.length} item(s) failed`,
    );
  }
  return results;
}
