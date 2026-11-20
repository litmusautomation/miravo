import { MiravoError } from "@miravo/shared";

export function createOperationAbortError(): MiravoError {
  const error = new MiravoError("Operation aborted.", "Retry the operation when ready.");
  error.name = "AbortError";
  return error;
}

export function createAbortError(): Error {
  const error = new Error("Operation cancelled.");
  error.name = "AbortError";
  return error;
}

export function throwIfOperationAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  throw createAbortError();
}

export function isOperationAbort(err: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (err instanceof Error && err.name === "AbortError");
}
