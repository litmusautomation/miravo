import { describe, expect, mock, test } from "bun:test";
import type { SSEEvent } from "../src/lib/integration-api.ts";
import { cancelIntegrationOperation, streamIntegrationApply } from "../src/lib/integration-api.ts";

function encodeSSE(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function createStreamResponse(events: readonly string[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(events.join("")));
        controller.close();
      },
    }),
    { status: 200 },
  );
}

function createJSONResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completeEvent(): string {
  return encodeSSE("complete", {
    operationId: "op-1",
    applied: 0,
    failed: 0,
    duration: 1,
    plan: {
      sourceMode: "static",
      targetHost: "le-host",
      scope: [],
      filters: {},
      entries: [],
    },
  });
}

describe("streamIntegrationApply", () => {
  test("dispatches log events and ignores unknown future events", async () => {
    const previousFetch = globalThis.fetch;
    const events: SSEEvent[] = [];
    let resolveComplete!: () => void;
    let rejectComplete!: (error: Error) => void;
    const completePromise = new Promise<void>((resolve, reject) => {
      resolveComplete = resolve;
      rejectComplete = reject;
    });

    const fetchMock = mock(async () =>
      createStreamResponse([
        encodeSSE("future", { message: "new server event" }),
        encodeSSE("accepted", {
          operationId: "op-1",
          type: "apply",
          targetId: "env-1",
          templateId: "smart-factory",
        }),
        encodeSSE("log", {
          level: "info",
          message: "Using live engine port for mqtt: :51234 (template declared :1883)",
          protocol: "mqtt",
          port: 51234,
          templatePort: 1883,
        }),
        completeEvent(),
      ]),
    );

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const onError = mock((error: Error) => {
        rejectComplete(error);
      });
      const controller = streamIntegrationApply(
        { targetId: "env-1", templateId: "smart-factory" },
        (event) => {
          events.push(event);
          if (event.event === "complete") resolveComplete();
        },
        onError,
      );

      await completePromise;
      controller.abort();

      expect(onError).not.toHaveBeenCalled();
      expect(events[0]).toEqual({
        event: "accepted",
        data: {
          operationId: "op-1",
          type: "apply",
          targetId: "env-1",
          templateId: "smart-factory",
        },
      });
      expect(events[1]).toEqual({
        event: "log",
        data: {
          level: "info",
          message: "Using live engine port for mqtt: :51234 (template declared :1883)",
          protocol: "mqtt",
          port: 51234,
          templatePort: 1883,
        },
      });
      expect(events[2]?.event).toBe("complete");
    } finally {
      globalThis.fetch = previousFetch;
    }
  });
});

describe("cancelIntegrationOperation", () => {
  test("returns true when the server accepts cancellation", async () => {
    const previousFetch = globalThis.fetch;
    const fetchMock = mock(async () => createJSONResponse({ cancelled: true }));

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await expect(cancelIntegrationOperation("op-1")).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("treats an already-complete operation as idempotent", async () => {
    const previousFetch = globalThis.fetch;
    const fetchMock = mock(async () =>
      createJSONResponse(
        {
          code: "NOT_FOUND",
          message: "Operation not found or already complete.",
        },
        404,
      ),
    );

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await expect(cancelIntegrationOperation("op-1")).resolves.toBe(false);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("keeps non-idempotent cancel failures visible", async () => {
    const previousFetch = globalThis.fetch;
    const fetchMock = mock(async () =>
      createJSONResponse(
        {
          code: "INTERNAL_ERROR",
          message: "Cancel registry unavailable.",
        },
        500,
      ),
    );

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await expect(cancelIntegrationOperation("op-1")).rejects.toThrow(
        "Cancel registry unavailable.",
      );
    } finally {
      globalThis.fetch = previousFetch;
    }
  });
});
