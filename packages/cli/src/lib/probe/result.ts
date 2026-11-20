import type {
  MemberProbeResult,
  ProbeCode,
  ProbeExitCode,
  ProbeOutcome,
  ProbeSelection,
} from "./types.ts";

export class ProbeError extends Error {
  constructor(readonly outcome: ProbeOutcome) {
    super(outcome.message);
  }
}

export function failure(
  code: ProbeCode,
  exitCode: ProbeExitCode,
  message: string,
  fix: string,
): ProbeOutcome {
  return { code, exitCode, message, fix };
}

export const VERIFIED: ProbeOutcome = {
  code: "VERIFIED",
  exitCode: 0,
  message:
    "Requested protocol observations received. Unchanged values alone do not prove causal behavior.",
};

export function pendingResult(selection: ProbeSelection): MemberProbeResult {
  return {
    asset: selection.tag.asset,
    member: selection.tag.member,
    address: selection.address,
    observations: [],
    outcome: failure(
      "INSUFFICIENT_OBSERVATIONS",
      2,
      "Not enough actual protocol observations received.",
      "Increase --timeout-ms, reduce --samples, or verify publication with an application client. Retained values may be old.",
    ),
  };
}

/** Highest numeric failure class wins, including mixed coverage/transport failures. */
export function aggregateOutcome(results: readonly MemberProbeResult[]): ProbeOutcome {
  return results.reduce<ProbeOutcome>(
    (worst, result) => (result.outcome.exitCode > worst.exitCode ? result.outcome : worst),
    VERIFIED,
  );
}

export function errorOutcome(error: unknown): ProbeOutcome {
  if (error instanceof ProbeError) return error.outcome;
  return failure(
    "INTERNAL_ERROR",
    4,
    "Probe encountered an internal failure.",
    "Retry with a matching CLI/server version; inspect the local server logs.",
  );
}

export function remainingMs(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ProbeError(deadlineOutcome());
  return remaining;
}

export function deadlineOutcome(): ProbeOutcome {
  return failure(
    "DEADLINE_EXCEEDED",
    2,
    "The total probe wall deadline expired.",
    "Check listener readiness and credentials, or increase --timeout-ms.",
  );
}

/** Deadline races also cover local discovery and lazy imports; clients close on the same signal. */
export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new ProbeError(deadlineOutcome()));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function sampleDelay(context: {
  intervalMs: number;
  signal: AbortSignal;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      context.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new ProbeError(deadlineOutcome()));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, context.intervalMs);
    context.signal.addEventListener("abort", onAbort, { once: true });
    if (context.signal.aborted) onAbort();
  });
}
