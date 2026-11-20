import { describe, expect, test } from "bun:test";
import type { ContentCatalog } from "@miravo/core";
import { ADMIN_API_PREFIX, ErrorEnvelopeSchema } from "@miravo/shared/admin";
import type { AdminRouteContext, RouteInput } from "../../admin-router.ts";
import { createSessionStore } from "../../session-store.ts";
import { handleIntegrationCleanupRoute } from "../integrations/cleanup.ts";

function createAbortedContext(signal: AbortSignal): AdminRouteContext {
  return {
    request: new Request(`http://127.0.0.1${ADMIN_API_PREFIX}/integrations/le/cleanup`, { signal }),
    url: new URL(`http://127.0.0.1${ADMIN_API_PREFIX}/integrations/le/cleanup`),
    server: {} as AdminRouteContext["server"],
    session: null,
    sessionId: null,
    basicAuthUsername: null,
    resolveBasicAuth: async () => ({ status: "missing" }),
    viewToken: null,
    viewTokenAuthorized: false,
    controlToken: "test-control-token",
    controlLocalOnly: true,
    engine: {
      getState: () => ({ factoryName: "factory-a" }),
    } as unknown as AdminRouteContext["engine"],
    auth: {
      verifyPassword: async () => false,
      isDefaultPassword: false,
      sessionStore: createSessionStore(),
      changePassword: async () => {},
    },
    wsHub: null,
    tickIntervalMs: 1000,
    getLastTickProgressAt: () => Date.now(),
    getContentCatalog: () => ({}) as ContentCatalog,
  };
}

describe("integration cleanup route", () => {
  test("returns cancellation instead of internal error when aborted during context resolution", async () => {
    const ac = new AbortController();
    ac.abort();
    const response = await handleIntegrationCleanupRoute(
      {
        params: {},
        query: {},
        body: { targetId: "env-1", templateId: "smart-factory" },
      } satisfies RouteInput,
      createAbortedContext(ac.signal),
    );
    const body = ErrorEnvelopeSchema.parse(await response.json());

    expect(response.status).toBe(499);
    expect(body.code).toBe("INVALID_REQUEST");
  });

  test("model: style requests are rejected as invalid, never an internal error", async () => {
    const response = await handleIntegrationCleanupRoute(
      {
        params: {},
        query: {},
        body: { targetId: "env-1", template: "model:pump" },
      } satisfies RouteInput,
      createAbortedContext(new AbortController().signal),
    );
    const body = ErrorEnvelopeSchema.parse(await response.json());

    expect(response.status).toBe(400);
    expect(body.code).toBe("INVALID_REQUEST");
  });

  test("a standalone asset id is a valid cleanup subject", async () => {
    const ac = new AbortController();
    ac.abort();
    const response = await handleIntegrationCleanupRoute(
      {
        params: {},
        query: {},
        body: { targetId: "env-1", assetId: "pump-001" },
      } satisfies RouteInput,
      createAbortedContext(ac.signal),
    );

    expect(response.status).toBe(499);
  });
});
