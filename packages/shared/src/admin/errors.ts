import { z } from "zod";

const ErrorCodeSchema = z.enum([
  "UNAUTHORIZED",
  "NOT_FOUND",
  "INVALID_REQUEST",
  "INTERNAL_ERROR",
  "VIEW_TOKEN_MISSING",
  "VIEW_TOKEN_INVALID",
  "VIEW_PEER_DENIED",
  "VIEW_LOCAL_ONLY",
]);

type ErrorCode = z.infer<typeof ErrorCodeSchema>;

const ErrorEnvelopeSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  hint: z.string().optional(),
});

const HTTP_STATUS_BY_ERROR_CODE = {
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  INVALID_REQUEST: 400,
  INTERNAL_ERROR: 500,
  VIEW_TOKEN_MISSING: 401,
  VIEW_TOKEN_INVALID: 401,
  VIEW_PEER_DENIED: 403,
  VIEW_LOCAL_ONLY: 403,
} as const satisfies Record<ErrorCode, number>;

class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly hint?: string | undefined;

  constructor(input: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly hint?: string | undefined;
    readonly status?: number | undefined;
  }) {
    super(input.message);
    this.name = "ApiError";
    this.code = input.code;
    this.status = input.status ?? HTTP_STATUS_BY_ERROR_CODE[input.code];
    this.hint = input.hint;
  }

  static is(err: unknown): err is ApiError {
    return err instanceof Error && (err as { name?: string }).name === "ApiError";
  }
}

function errorCodeToHttpStatus(code: ErrorCode): number {
  return HTTP_STATUS_BY_ERROR_CODE[code];
}

export type { ErrorCode };
export {
  ApiError,
  ErrorCodeSchema,
  ErrorEnvelopeSchema,
  errorCodeToHttpStatus,
  HTTP_STATUS_BY_ERROR_CODE,
};
