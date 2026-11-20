import { ApiError } from "@miravo/shared/admin";

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  return fallback;
}

function getErrorDescription(error: unknown): string | undefined {
  if (ApiError.is(error) && error.hint?.trim()) return error.hint;
  return undefined;
}

export { getErrorDescription, getErrorMessage };
