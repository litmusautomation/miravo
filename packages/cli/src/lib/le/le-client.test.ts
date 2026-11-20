import { describe, expect, mock, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import { isRetryableLEError, LEClient, LEClientError } from "./le-client.ts";

describe("isRetryableLEError", () => {
  test("walks one level of cause", () => {
    const error = Object.defineProperty(new Error("wrapped"), "cause", {
      value: new LEClientError("LE /devicehub/v2 returned 503", "retry", "/devicehub/v2", 503),
    });
    expect(isRetryableLEError(error)).toBe(true);
  });

  test("matches broader transient substrings", () => {
    for (const message of ["service unavailable", "gateway timeout", "ECONNRESET"]) {
      expect(isRetryableLEError(new LEClientError(message, "retry", "/devicehub/v2"))).toBe(true);
    }
  });
});

describe("LEClient cancellation", () => {
  test("external abort cancels the in-flight fetch without waiting for the LE timeout", async () => {
    const previousFetch = globalThis.fetch;
    const ac = new AbortController();
    let fetchSignal: AbortSignal | undefined;
    let rejectFetch!: (reason: unknown) => void;

    const fetchMock = mock(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      fetchSignal = init?.signal ?? undefined;
      init?.signal?.addEventListener("abort", () => {
        rejectFetch(new DOMException("Aborted", "AbortError"));
      });
      return new Promise<Response>((_resolve, reject) => {
        rejectFetch = reject;
      });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const client = new LEClient({ hostname: "le.example.local", apiToken: "token" });
      const request = client.gql("/devicehub/v2", "query { ListDevices { ID } }", undefined, {
        signal: ac.signal,
      });

      ac.abort();

      let captured: MiravoError | undefined;
      try {
        await request;
      } catch (error) {
        if (error instanceof MiravoError) captured = error;
      }
      expect(captured).toBeInstanceOf(MiravoError);
      expect(captured?.fix).toContain("Retry");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchSignal?.aborted).toBe(true);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });
});

describe("LEClient devinfo version", () => {
  test("returns the firmware version from GET /sysinfo/devinfo", async () => {
    const previousFetch = globalThis.fetch;
    const fetchMock = mock(async () => Response.json({ firmwareVersion: "4.0.10" }));

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const client = new LEClient({ hostname: "le.example.local", apiToken: "token" });

      await expect(client.checkDevinfoVersion()).resolves.toEqual({ version: "4.0.10" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });
});
