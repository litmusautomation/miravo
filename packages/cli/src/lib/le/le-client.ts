/**
 * Litmus Edge GraphQL client.
 *
 * Handles HTTP Basic Auth (API key as username, empty password),
 * TLS skip-verify, and 30-second per-call timeout.
 */

import { MiravoError } from "@miravo/shared";

import { createOperationAbortError } from "./le-abort.ts";
import { extractLitmusEdgeVersion } from "./le-version.ts";

const LE_TIMEOUT_MS = 30_000;

export interface LERequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface LEClientConfig {
  readonly hostname: string;
  readonly apiToken: string;
}

interface GQLResponse<T = unknown> {
  readonly data?: T;
  readonly errors?: readonly { message: string }[];
}

function buildLEClientFix(endpoint: string, statusCode?: number): string {
  if (statusCode === 401 || statusCode === 403) {
    return (
      "Check LITMUS_EDGE_API_TOKEN (or the saved target's token) and verify the token has permission " +
      `for ${endpoint}.`
    );
  }
  if (statusCode === 404) {
    return `LE endpoint "${endpoint}" was not found. Check your Litmus Edge version and hostname.`;
  }
  return (
    "Check --le-hostname and LITMUS_EDGE_API_TOKEN (or use --target) and ensure Litmus Edge is reachable over HTTPS " +
    "from this machine."
  );
}

export class LEClientError extends MiravoError {
  constructor(
    message: string,
    fix: string,
    readonly endpoint: string,
    readonly statusCode?: number,
  ) {
    super(message, fix);
    this.name = "LEClientError";
  }
}

const RETRYABLE_STATUS = new Set([500, 502, 503, 504]);
const RETRYABLE_MESSAGE =
  /timed out|request failed:|timeout|service unavailable|bad gateway|gateway timeout|econnreset|econnrefused/;

export function isRetryableLEError(error: unknown): boolean {
  if (!(error instanceof LEClientError)) {
    if (error instanceof Error) {
      const cause = (error as { readonly cause?: unknown }).cause;
      if (cause !== undefined) return isRetryableLEError(cause);
    }
    return false;
  }
  if (error.statusCode !== undefined && RETRYABLE_STATUS.has(error.statusCode)) return true;
  const message = error.message.toLowerCase();
  return RETRYABLE_MESSAGE.test(message);
}

export function preserveRetryableLECause<T extends Error>(error: T, cause: unknown): T {
  if (isRetryableLEError(cause)) Object.defineProperty(error, "cause", { value: cause });
  return error;
}

/** Per-entry retry delays for transient LE transport errors (see `isRetryableLEError`). */
export const LE_ENTRY_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000];

export class LEClient {
  private readonly baseUrl: string;
  private readonly authHeader: string;

  constructor(config: LEClientConfig) {
    const host = config.hostname.includes("://") ? config.hostname : `https://${config.hostname}`;
    this.baseUrl = host.replace(/\/$/, "");
    this.authHeader = `Basic ${btoa(`${config.apiToken}:`)}`;
  }

  async gql<T = unknown>(
    endpoint: string,
    query: string,
    variables?: Record<string, unknown>,
    options: LERequestOptions = {},
  ): Promise<T> {
    const operationSignal = options.signal;
    if (operationSignal?.aborted) {
      throw createOperationAbortError();
    }

    const url = `${this.baseUrl}${endpoint}`;
    const controller = new AbortController();
    let timedOut = false;
    const onOperationAbort = () => controller.abort();
    operationSignal?.addEventListener("abort", onOperationAbort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LE_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: this.authHeader,
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
        tls: { rejectUnauthorized: false },
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new LEClientError(
          `LE ${endpoint} returned ${res.status}: ${body}`,
          buildLEClientFix(endpoint, res.status),
          endpoint,
          res.status,
        );
      }

      const json = (await res.json()) as GQLResponse<T>;
      if (json.errors?.length) {
        throw new LEClientError(
          `LE GraphQL error from ${endpoint}: ${json.errors.map((e) => e.message).join("; ")}`,
          buildLEClientFix(endpoint),
          endpoint,
        );
      }
      if (!json.data) {
        throw new LEClientError(
          `LE ${endpoint} returned empty data`,
          buildLEClientFix(endpoint),
          endpoint,
        );
      }
      return json.data;
    } catch (err) {
      if (err instanceof LEClientError) throw err;
      if (operationSignal?.aborted && !timedOut) {
        throw createOperationAbortError();
      }
      if (err instanceof Error && err.name === "AbortError") {
        throw new LEClientError(
          `LE ${endpoint} timed out after ${LE_TIMEOUT_MS}ms`,
          `Check network connectivity to ${url} and verify Litmus Edge is healthy.`,
          endpoint,
        );
      }
      throw new LEClientError(
        `LE ${endpoint} request failed: ${err instanceof Error ? err.message : String(err)}`,
        buildLEClientFix(endpoint),
        endpoint,
      );
    } finally {
      clearTimeout(timeout);
      operationSignal?.removeEventListener("abort", onOperationAbort);
    }
  }

  /** Verifies credentials via Digital Twins GraphQL (`Healthz`). Prefer `checkDevinfoVersion` for lightweight connectivity checks. */
  async checkAuth(options: LERequestOptions = {}): Promise<void> {
    await this.gql<{ Healthz: boolean }>(
      "/digital-twins/v2",
      "query { Healthz }",
      undefined,
      options,
    );
  }

  /** Verifies reachability + auth via `GET /sysinfo/devinfo` and returns the LE product version. */
  async checkDevinfoVersion(
    options: LERequestOptions = {},
  ): Promise<{ readonly version: string | undefined }> {
    const operationSignal = options.signal;
    if (operationSignal?.aborted) {
      throw createOperationAbortError();
    }
    const path = "/sysinfo/devinfo";
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    let timedOut = false;
    const onOperationAbort = () => controller.abort();
    operationSignal?.addEventListener("abort", onOperationAbort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LE_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: "GET",
        headers: { Authorization: this.authHeader },
        signal: controller.signal,
        tls: { rejectUnauthorized: false },
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new LEClientError(
          `LE ${path} returned ${res.status}: ${body}`,
          buildLEClientFix(path, res.status),
          path,
          res.status,
        );
      }

      const data: unknown = await res.json().catch(() => {
        throw new LEClientError(`LE ${path} returned non-JSON body`, buildLEClientFix(path), path);
      });
      if (data === null || typeof data !== "object") {
        throw new LEClientError(
          `LE ${path} returned unexpected JSON`,
          buildLEClientFix(path),
          path,
        );
      }
      return { version: extractLitmusEdgeVersion(data) };
    } catch (err) {
      if (err instanceof LEClientError) throw err;
      if (operationSignal?.aborted && !timedOut) {
        throw createOperationAbortError();
      }
      if (err instanceof Error && err.name === "AbortError") {
        throw new LEClientError(
          `LE ${path} timed out after ${LE_TIMEOUT_MS}ms`,
          `Check network connectivity to ${url} and verify Litmus Edge is healthy.`,
          path,
        );
      }
      throw new LEClientError(
        `LE ${path} request failed: ${err instanceof Error ? err.message : String(err)}`,
        buildLEClientFix(path),
        path,
      );
    } finally {
      clearTimeout(timeout);
      operationSignal?.removeEventListener("abort", onOperationAbort);
    }
  }
}
