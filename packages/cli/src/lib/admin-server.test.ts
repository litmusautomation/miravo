import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { Buffer } from "node:buffer";
import type { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { EngineCoreMetrics, EngineStateSnapshot } from "@miravo/core";
import { ContentCatalog, createEventBus } from "@miravo/core";
import {
  type AvailableAdapter,
  type CommandResult,
  ConsoleBootstrapResponseSchema,
  type EngineCommand,
  type LoadedTemplate,
  MiravoError,
} from "@miravo/shared";
import {
  ADMIN_API_PREFIX,
  AdminEndpoints,
  type ErrorCode,
  ErrorEnvelopeSchema,
} from "@miravo/shared/admin";
import { resetAuthFailuresForTest } from "./admin-handlers/auth.ts";
import { isWithinConsoleDir, startAdminServer } from "./admin-server.ts";
import * as leApply from "./le/le-apply.ts";
import * as leCleanup from "./le/le-cleanup.ts";
import { LEClient } from "./le/le-client.ts";
import * as leConnection from "./le/le-connection-test.ts";
import { LEDeviceHub } from "./le/le-devicehub.ts";
import * as leOperations from "./le/le-integration-operations.ts";
import * as leTargets from "./le/le-targets.ts";
import { createSessionStore } from "./session-store.ts";
import { createCatalog } from "./template-locator.ts";

const isolatedHome = mkdtempSync(join(tmpdir(), "miravo-admin-test-"));
const previousHome = Bun.env["MIRAVO_HOME"];
beforeAll(() => {
  Bun.env["MIRAVO_HOME"] = isolatedHome;
});
afterAll(() => {
  if (previousHome === undefined) delete Bun.env["MIRAVO_HOME"];
  else Bun.env["MIRAVO_HOME"] = previousHome;
  rmSync(isolatedHome, { recursive: true, force: true });
});

function testAuth() {
  return {
    verifyPassword: async (pw: string) => pw === "testpass",
    isDefaultPassword: false,
    sessionStore: createSessionStore(),
    changePassword: async (_old: string, _new: string) => {},
  };
}

async function loginAndGetCookie(baseUrl: string, password = "testpass"): Promise<string> {
  const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password }),
  });
  if (!res.ok) throw new Error(`Login failed: ${res.status}`);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0] ?? "";
}

function basicAuthHeader(password = "testpass", username = "admin"): string {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

async function canBindLocalTcp(): Promise<boolean> {
  const probe = createServer();
  return new Promise((resolve) => {
    const cleanup = () => {
      try {
        probe.close();
      } catch {}
    };

    (probe as unknown as EventEmitter).once("error", () => {
      cleanup();
      resolve(false);
    });
    (probe as unknown as EventEmitter).once("listening", () => {
      cleanup();
      resolve(true);
    });
    probe.listen(0, "127.0.0.1");
  });
}

async function reservePort(): Promise<number> {
  const probe = createServer();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      try {
        probe.close();
      } catch {}
    };

    (probe as unknown as EventEmitter).once("error", (error: Error) => {
      cleanup();
      reject(error);
    });
    (probe as unknown as EventEmitter).once("listening", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        cleanup();
        reject(new Error("Failed to reserve a local TCP port for the admin server test."));
        return;
      }

      const { port } = address;
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
    probe.listen(0, "127.0.0.1");
  });
}

const TCP_AVAILABLE = await canBindLocalTcp();
const describeIfTcp = TCP_AVAILABLE ? describe : describe.skip;

function createMockAdminEngine(
  initialState: EngineCoreMetrics["state"],
  tickIntervalMs: number,
  connectedAdapters: string[] = [],
  enabledAdapters: string[] = [],
) {
  const runtime = {
    state: initialState as EngineCoreMetrics["state"],
    tickCount: 0,
    lastTickProgressAt: performance.now(),
    executedCommands: [] as EngineCommand[],
    connectedAdapters: [...connectedAdapters],
    enabledAdapters: [...enabledAdapters],
    availableAdapters: [] as AvailableAdapter[],
    loadedTemplates: [] as LoadedTemplate[],
  };

  const snapshot: EngineStateSnapshot = {
    factoryName: "test-sim",
    models: [],
    assets: [],
    config: {
      seed: 1,
      tickIntervalMs,
      timeMultiplier: 1,
      adapters: [],
    },
  };

  return {
    engine: {
      getMetrics: () => ({
        factoryName: snapshot.factoryName,
        core: {
          state: runtime.state,
          tickCount: runtime.tickCount,
          simulationTimeSeconds: 0,
          assetCount: 1,
          memberValueCount: 1,
          quarantinedAssetCount: 0,
          engineErrorsCount: 0,
          tickOverrunsCount: 0,
          circuitBreakerTripsCount: 0,
          uptimeMs: 0,
          actualTicksPerSecond: 1,
        },
        fleet: {
          modelBreakdown: [{ model: "test-sensor", count: 1 }],
          lifecycleBreakdown: { running: 1 },
          activeFaultCount: 0,
          faultBreakdown: [],
        },
        adapters: runtime.connectedAdapters.map((name) => ({
          name,
          metrics: { connected: true },
        })),
      }),
      getState: () => ({
        ...snapshot,
        availableAdapters:
          runtime.availableAdapters.length > 0
            ? runtime.availableAdapters
            : runtime.enabledAdapters.map((name) => ({
                name,
                enabled: true,
                pending: false,
                config: {},
              })),
      }),
      getAvailableAdapters: () =>
        runtime.availableAdapters.length > 0
          ? runtime.availableAdapters
          : runtime.enabledAdapters.map((name) => ({
              name,
              enabled: true,
              config: {},
            })),
      getAssetDetail: (_id: string) => undefined,
      getModelSchema: (_name: string) => undefined,
      getEventLog: () => ({ events: [], nextCursor: null, hasMore: false }),
      getLoadedTemplates: () => runtime.loadedTemplates,
      getAssetDetails: () => [],
      getLines: () => [],
      getTimeMultiplier: () => 1,
      getManifest: () => ({
        generatedAt: new Date().toISOString(),
        protocols: {},
        tags: [],
        summary: { totalTags: 0, totalAssets: 0, enabledProtocols: [] },
      }),
      execute: async (command: EngineCommand): Promise<CommandResult> => {
        runtime.executedCommands.push(command);
        return {
          success: true,
          command: command.type,
          correlationId: command.correlationId,
          message: `Executed ${command.type}`,
        };
      },
    },
    setState(state: EngineCoreMetrics["state"]) {
      runtime.state = state;
    },
    setTickCount(tickCount: number) {
      runtime.tickCount = tickCount;
    },
    setLastTickProgressAt(timestamp: number) {
      runtime.lastTickProgressAt = timestamp;
    },
    getLastTickProgressAt() {
      return runtime.lastTickProgressAt;
    },
    getExecutedCommands() {
      return [...runtime.executedCommands];
    },
    setConnectedAdapters(adapterNames: string[]) {
      runtime.connectedAdapters = [...adapterNames];
    },
    setEnabledAdapters(adapterNames: string[]) {
      runtime.enabledAdapters = [...adapterNames];
    },
    setAvailableAdapters(adapters: readonly AvailableAdapter[]) {
      runtime.availableAdapters = [...adapters];
    },
    setLoadedTemplates(templates: readonly LoadedTemplate[]) {
      runtime.loadedTemplates = [...templates];
    },
  };
}

function serverBaseUrl(endpoint: string): string {
  const url = new URL(endpoint);
  return `http://127.0.0.1:${url.port}`;
}

async function expectErrorEnvelope(
  response: Response,
  expected: {
    readonly status: number;
    readonly code: ErrorCode;
    readonly message: string;
    readonly hint?: string | undefined;
  },
): Promise<void> {
  expect(response.status).toBe(expected.status);
  const parsed = ErrorEnvelopeSchema.safeParse(await response.json());
  expect(parsed.success).toBe(true);
  if (!parsed.success) {
    throw new Error("Expected an admin error envelope.");
  }
  expect(parsed.data.code).toBe(expected.code);
  expect(parsed.data.message).toBe(expected.message);
  if (expected.hint !== undefined) {
    expect(parsed.data.hint).toContain(expected.hint);
  }
}

function sampleRouteParam(name: string): string {
  switch (name) {
    case "id":
      return "pump-001";
    case "name":
      return "pump";
    case "operationId":
      return "op-001";
    default:
      return `sample-${name}`;
  }
}

function unprefixedAdminPath(path: string): string {
  return path
    .slice(ADMIN_API_PREFIX.length)
    .replace(/:([A-Za-z][A-Za-z0-9]*)/g, (_match, name: string) => sampleRouteParam(name));
}

const rootAdminRouteCases: ReadonlyArray<readonly [method: string, pathname: string]> =
  AdminEndpoints.map((endpoint) => [endpoint.method, unprefixedAdminPath(endpoint.path)] as const);

interface StartServerOptions {
  readonly state: EngineCoreMetrics["state"];
  readonly tickIntervalMs?: number;
  readonly host?: string;
  readonly connectedAdapters?: string[];
  readonly enabledAdapters?: string[];
  readonly getLeExport?:
    | ((
        id: string,
        opts: {
          host: string;
          protocol: import("@miravo/shared").ProtocolName | undefined;
          exposedPorts: import("@miravo/shared").IntegrationExposedPorts;
        },
      ) => Promise<{ templateJson: string; tagsCSV: string } | null>)
    | undefined;
  readonly getModelYaml?: ((name: string) => Promise<string | null>) | undefined;
  readonly getTemplateYaml?: ((id: string) => Promise<string | null>) | undefined;
  readonly contentCatalog?: ContentCatalog | undefined;
  readonly loadedTemplates?: readonly LoadedTemplate[] | undefined;
  readonly consoleDir?: string | undefined;
  readonly auth?: ReturnType<typeof testAuth> | undefined;
  readonly ws?: boolean | undefined;
}

async function startTestServer(
  options: StartServerOptions,
  handles: Array<{ stop: () => Promise<void> }>,
) {
  const port = await reservePort();
  const contentCatalog = options.contentCatalog ?? createCatalog();
  const mock = createMockAdminEngine(
    options.state,
    options.tickIntervalMs ?? 1000,
    options.connectedAdapters,
    options.enabledAdapters,
  );
  mock.setLoadedTemplates(options.loadedTemplates ?? []);
  const handle = startAdminServer({
    engine: mock.engine,
    network: {
      host: options.host ?? "127.0.0.1",
      port,
      tickIntervalMs: options.tickIntervalMs ?? 1000,
    },
    protocols: {
      getLastTickProgressAt: () => mock.getLastTickProgressAt(),
    },
    auth: options.auth ?? testAuth(),
    ws: options.ws ? { bus: createEventBus() } : undefined,
    getContentCatalog: () => contentCatalog,
    consoleDir: options.consoleDir,
    getLeExport: options.getLeExport,
    getModelYaml: options.getModelYaml,
    getTemplateYaml: options.getTemplateYaml,
  });
  handles.push(handle);
  const baseUrl = serverBaseUrl(handle.endpoint);
  return { mock, baseUrl };
}

async function startShutdownTestServer(handles: Array<{ stop: () => Promise<void> }>): Promise<{
  baseUrl: string;
  getShutdownReason: () => string;
}> {
  const port = await reservePort();
  const mock = createMockAdminEngine("running", 1000);
  let shutdownReason = "";
  const handle = startAdminServer({
    engine: mock.engine,
    network: { host: "127.0.0.1", port, tickIntervalMs: 1000 },
    protocols: { getLastTickProgressAt: () => mock.getLastTickProgressAt() },
    auth: testAuth(),
    requestShutdown: (reason) => {
      shutdownReason = reason;
    },
  });
  handles.push(handle);
  return { baseUrl: serverBaseUrl(handle.endpoint), getShutdownReason: () => shutdownReason };
}

describeIfTcp("admin server", () => {
  const handles: Array<{ stop: () => Promise<void> }> = [];

  afterEach(async () => {
    for (const handle of handles) {
      await handle.stop();
    }
    handles.length = 0;
    delete Bun.env["MIRAVO_NO_DISK_SPEC"];
    resetAuthFailuresForTest();
    mock.restore();
  });

  test("stop closes an in-flight HTTP request without waiting for its handler", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string>();
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getModelYaml: async () => {
          entered.resolve();
          return release.promise;
        },
      },
      handles,
    );
    const request = fetch(`${baseUrl}${ADMIN_API_PREFIX}/catalog/models/pump/yaml`, {
      headers: { authorization: basicAuthHeader() },
    }).catch(() => null);
    await entered.promise;
    const handle = handles.pop();
    if (!handle) throw new Error("Missing admin server handle.");
    const stopped = handle.stop();
    try {
      expect(
        await Promise.race([stopped.then(() => true), Bun.sleep(1000).then(() => false)]),
      ).toBe(true);
    } finally {
      release.resolve("name: pump");
      await request;
      await stopped;
    }
  });

  test.each([
    {
      label: "200 when running and mqtt connected",
      state: "running" as const,
      healthStatus: 200,
      readyStatus: 200,
      enabledAdapters: ["mqtt"] as string[],
      connectedAdapters: ["mqtt"] as string[],
    },
    {
      label: "503 when paused",
      state: "paused" as const,
      healthStatus: 200,
      readyStatus: 503,
      enabledAdapters: [] as string[],
      connectedAdapters: [] as string[],
    },
  ])(
    "/api/readyz returns $label",
    async ({ state, healthStatus, readyStatus, enabledAdapters, connectedAdapters }) => {
      const { baseUrl } = await startTestServer(
        { state, enabledAdapters, connectedAdapters },
        handles,
      );

      const health = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/healthz`);
      const ready = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);

      expect(health.status).toBe(healthStatus);
      expect(ready.status).toBe(readyStatus);
    },
  );

  test("isWithinConsoleDir accepts both POSIX and Windows separators", () => {
    expect(isWithinConsoleDir("/tmp/console-dist/assets/app.js", "/tmp/console-dist")).toBe(true);
    expect(
      isWithinConsoleDir("C:\\tmp\\console-dist\\assets\\app.js", "C:\\tmp\\console-dist"),
    ).toBe(true);
    expect(isWithinConsoleDir("/tmp/console-dist-2/assets/app.js", "/tmp/console-dist")).toBe(
      false,
    );
    expect(
      isWithinConsoleDir("C:\\tmp\\console-dist-2\\assets\\app.js", "C:\\tmp\\console-dist"),
    ).toBe(false);
  });

  test("serves console static assets with JavaScript content type", async () => {
    const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
    try {
      await mkdir(join(consoleDir, "assets"), { recursive: true });
      await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");
      await writeFile(join(consoleDir, "assets", "app.js"), "console.log('ok');\n");

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          consoleDir,
        },
        handles,
      );

      const assetResponse = await fetch(`${baseUrl}/assets/app.js`);
      expect(assetResponse.status).toBe(200);
      expect(assetResponse.headers.get("content-type")?.toLowerCase()).toContain("javascript");
      expect(await assetResponse.text()).toContain("console.log('ok');");

      const indexResponse = await fetch(`${baseUrl}/`);
      expect(indexResponse.status).toBe(200);
      expect(await indexResponse.text()).toContain("<!doctype html>");
    } finally {
      await rm(consoleDir, { recursive: true, force: true });
    }
  });

  test("missing console asset returns 404 instead of console fallback", async () => {
    const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
    try {
      await mkdir(join(consoleDir, "assets"), { recursive: true });
      await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          consoleDir,
        },
        handles,
      );

      const response = await fetch(`${baseUrl}/assets/missing.js`);
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")?.toLowerCase()).toContain("application/json");
      expect(await response.text()).not.toContain("<!doctype html>");
    } finally {
      await rm(consoleDir, { recursive: true, force: true });
    }
  });

  test.each([
    "/catalog",
    "/catalog/",
    "/events",
    "/events/",
    "/models",
    "/models/",
    "/integrations",
    "/integrations/",
    "/asset/pump-001",
  ])("root SPA route %s serves console index", async (pathname) => {
    const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
    try {
      await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          consoleDir,
        },
        handles,
      );

      const response = await fetch(`${baseUrl}${pathname}`, {
        headers: {
          accept: "text/html",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")?.toLowerCase()).toContain("text/html");
      expect(await response.text()).toContain("<!doctype html>");
    } finally {
      await rm(consoleDir, { recursive: true, force: true });
    }
  });

  test("API-style root fetch returns JSON 404 instead of console index", async () => {
    const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
    try {
      await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          consoleDir,
        },
        handles,
      );

      const response = await fetch(`${baseUrl}/catalog`, {
        headers: { accept: "application/json" },
      });
      await expectErrorEnvelope(response, {
        status: 404,
        code: "NOT_FOUND",
        message: "Not found.",
      });
    } finally {
      await rm(consoleDir, { recursive: true, force: true });
    }
  });

  test.each(["application/json", "application/json, text/html;q=0.1"])(
    "API-style /events fetch with accept %s returns JSON 404",
    async (accept) => {
      const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
      try {
        await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");

        const { baseUrl } = await startTestServer(
          {
            state: "running",
            consoleDir,
          },
          handles,
        );

        const response = await fetch(`${baseUrl}/events`, {
          headers: { accept },
        });
        await expectErrorEnvelope(response, {
          status: 404,
          code: "NOT_FOUND",
          message: "Not found.",
          hint: ADMIN_API_PREFIX,
        });
      } finally {
        await rm(consoleDir, { recursive: true, force: true });
      }
    },
  );

  test.each(rootAdminRouteCases)("root admin %s %s returns JSON 404", async (method, pathname) => {
    const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
    try {
      await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          consoleDir,
        },
        handles,
      );

      const response = await fetch(`${baseUrl}${pathname}`, { method });
      await expectErrorEnvelope(response, {
        status: 404,
        code: "NOT_FOUND",
        message: "Not found.",
        hint: ADMIN_API_PREFIX,
      });
    } finally {
      await rm(consoleDir, { recursive: true, force: true });
    }
  });

  test("/api/events dispatches the admin API route", async () => {
    const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
    try {
      await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          consoleDir,
        },
        handles,
      );

      const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/events`, {
        headers: {
          accept: "text/html",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")?.toLowerCase()).toContain("application/json");
      const parsed = ErrorEnvelopeSchema.safeParse(await response.json());
      expect(parsed.success).toBe(true);
      if (!parsed.success) {
        throw new Error("Expected an admin error envelope.");
      }
      expect(parsed.data.code).toBe("UNAUTHORIZED");
    } finally {
      await rm(consoleDir, { recursive: true, force: true });
    }
  });

  test("unknown /api path returns JSON 404 instead of console fallback", async () => {
    const consoleDir = await mkdtemp(join(tmpdir(), "miravo-console-dist-"));
    try {
      await writeFile(join(consoleDir, "index.html"), "<!doctype html><title>console</title>\n");

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          consoleDir,
        },
        handles,
      );

      const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/not-found`);

      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")?.toLowerCase()).toContain("application/json");
      const text = await response.text();
      expect(text).not.toContain("<!doctype html>");
      const parsed = ErrorEnvelopeSchema.safeParse(JSON.parse(text));
      expect(parsed.success).toBe(true);
      if (!parsed.success) {
        throw new Error("Expected an admin error envelope.");
      }
      expect(parsed.data.code).toBe("NOT_FOUND");
    } finally {
      await rm(consoleDir, { recursive: true, force: true });
    }
  });

  test.each(["mqtt", "opcua", "modbus", "s7"])(
    "/api/readyz returns 503 when %s is enabled but disconnected",
    async (protocol) => {
      const { baseUrl } = await startTestServer(
        {
          state: "running",
          enabledAdapters: [protocol],
        },
        handles,
      );

      const ready = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);
      expect(ready.status).toBe(503);
      const body = (await ready.json()) as { reason?: string };
      expect(body.reason).toBe(`${protocol} disconnected`);
    },
  );

  test("/api/readyz follows live adapter enablement instead of boot-time flags", async () => {
    const { mock, baseUrl } = await startTestServer({ state: "running" }, handles);

    const initiallyReady = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);
    expect(initiallyReady.status).toBe(200);

    mock.setEnabledAdapters(["mqtt"]);
    const disconnected = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);
    expect(disconnected.status).toBe(503);

    mock.setConnectedAdapters(["mqtt"]);
    const connected = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);
    expect(connected.status).toBe(200);

    mock.setEnabledAdapters([]);
    mock.setConnectedAdapters([]);
    const disabledAgain = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);
    expect(disabledAgain.status).toBe(200);
  });

  test("/api/healthz returns 503 on the first probe after running tick loop stalls", async () => {
    const { mock, baseUrl } = await startTestServer({ state: "running" }, handles);
    mock.setLastTickProgressAt(performance.now() - 3_500);

    const stalled = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/healthz`);
    expect(stalled.status).toBe(503);

    mock.setLastTickProgressAt(performance.now());
    mock.setTickCount(1);
    const recovered = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/healthz`);
    expect(recovered.status).toBe(200);
  });

  test("GET /api/openapi.json serves generated OpenAPI document without auth", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/openapi.json`);
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(body["openapi"]).toBe("3.0.3");
    expect(body["paths"]).toBeDefined();
  });

  test("GET /api/openapi.json serves the embedded document when disk access is disabled", async () => {
    Bun.env["MIRAVO_NO_DISK_SPEC"] = "1";
    const { baseUrl } = await startTestServer({ state: "running" }, handles);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/openapi.json`);
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body["openapi"]).toBe("3.0.3");
    expect(body["paths"]).toBeDefined();
  });

  test("GET /api/metrics returns the engine metrics snapshot", async () => {
    const { mock, baseUrl } = await startTestServer({ state: "running" }, handles);
    mock.setTickCount(12);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/metrics`, {
      headers: { cookie },
    });
    const body = (await response.json()) as {
      core: { tickCount: number; state: EngineCoreMetrics["state"] };
      factoryName: string;
    };

    expect(response.status).toBe(200);
    expect(body.factoryName).toBe("test-sim");
    expect(body.core.tickCount).toBe(12);
    expect(body.core.state).toBe("running");
  });

  test("GET /api/state returns the engine state snapshot", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/state`, {
      headers: { cookie },
    });
    const body = (await response.json()) as EngineStateSnapshot;

    expect(response.status).toBe(200);
    expect(body.factoryName).toBe("test-sim");
    expect(body.config.tickIntervalMs).toBe(1000);
  });

  test("POST /api/commands validates and dispatches engine commands", async () => {
    const { mock, baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        type: "pause",
        correlationId: "req-1",
      }),
    });
    const body = (await response.json()) as CommandResult;

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.command).toBe("pause");
    expect(mock.getExecutedCommands()).toEqual([{ type: "pause", correlationId: "req-1" }]);
  });

  test("POST /api/commands requires auth", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "pause", correlationId: "req-1" }),
    });
    await expectErrorEnvelope(response, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized.",
      hint: "Valid session or Basic Auth required.",
    });
  });

  test("POST /api/commands accepts Basic Auth", async () => {
    const { mock, baseUrl } = await startTestServer({ state: "running" }, handles);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(),
      },
      body: JSON.stringify({
        type: "pause",
        correlationId: "req-basic",
      }),
    });
    const body = (await response.json()) as CommandResult;

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.command).toBe("pause");
    expect(mock.getExecutedCommands()).toEqual([{ type: "pause", correlationId: "req-basic" }]);
  });

  test("POST /api/commands rejects wrong Basic Auth credentials", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader("wrong"),
      },
      body: JSON.stringify({
        type: "pause",
        correlationId: "req-basic",
      }),
    });

    await expectErrorEnvelope(response, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized.",
      hint: "Valid session or Basic Auth required.",
    });
  });

  test("POST /api/commands throttles repeated Basic Auth failures", async () => {
    let verifyCalls = 0;
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        auth: {
          ...testAuth(),
          verifyPassword: async (pw: string) => {
            verifyCalls += 1;
            return pw === "testpass";
          },
        },
      },
      handles,
    );

    for (let i = 0; i < 8; i += 1) {
      const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: basicAuthHeader("wrong"),
        },
        body: JSON.stringify({
          type: "pause",
          correlationId: `req-basic-${i}`,
        }),
      });
      expect(response.status).toBe(401);
    }

    const invalidAfterLimit = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader("wrong"),
      },
      body: JSON.stringify({
        type: "pause",
        correlationId: "req-basic-limited",
      }),
    });

    const validAfterLimit = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(),
      },
      body: JSON.stringify({
        type: "pause",
        correlationId: "req-basic-valid",
      }),
    });

    expect(invalidAfterLimit.status).toBe(429);
    expect(validAfterLimit.status).toBe(429);
    expect(verifyCalls).toBe(8);
  });

  test("bad Basic Auth on optional bootstrap throttles protected routes", async () => {
    let verifyCalls = 0;
    const { mock, baseUrl } = await startTestServer(
      {
        state: "running",
        auth: {
          ...testAuth(),
          verifyPassword: async (pw: string) => {
            verifyCalls += 1;
            return pw === "testpass";
          },
        },
      },
      handles,
    );

    for (let i = 0; i < 8; i += 1) {
      const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`, {
        headers: { authorization: basicAuthHeader("wrong") },
      });
      expect(response.status).toBe(200);
    }

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(),
      },
      body: JSON.stringify({
        type: "pause",
        correlationId: "req-basic-after-optional",
      }),
    });

    expect(response.status).toBe(429);
    expect(verifyCalls).toBe(8);
    expect(mock.getExecutedCommands()).toEqual([]);
  });

  test("POST /api/commands returns 400 for invalid JSON", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: "{bad json",
    });
    await expectErrorEnvelope(response, {
      status: 400,
      code: "INVALID_REQUEST",
      message: "Invalid JSON in command request body.",
      hint: '{"type":"pause"}',
    });
  });

  test("POST /api/commands returns 400 for invalid command shape", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ type: "setSpeed" }),
    });
    await expectErrorEnvelope(response, {
      status: 400,
      code: "INVALID_REQUEST",
      message: "Invalid command request body.",
      hint: "setSpeed",
    });
    expect(response.headers.get("x-correlation-id")).toBeNull();
  });

  test("POST /api/commands rejects oversized JSON bodies", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ type: "pause", padding: "x".repeat(1024 * 1024) }),
    });

    await expectErrorEnvelope(response, {
      status: 413,
      code: "INVALID_REQUEST",
      message: "Request body too large.",
      hint: "JSON request bodies are limited",
    });
  });

  test("GET /api/catalog/templates/:id/le-template.json returns 400 when host is missing", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getLeExport: async () => ({
          templateJson: JSON.stringify({ ok: true }),
          tagsCSV: "name,value\n",
        }),
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(
      `${baseUrl}${ADMIN_API_PREFIX}/catalog/templates/smart-factory/le-template.json`,
      {
        headers: { cookie },
      },
    );
    await expectErrorEnvelope(response, {
      status: 400,
      code: "INVALID_REQUEST",
      message: "Invalid query string.",
      hint: "expected string, received undefined",
    });
  });

  test("GET /api/catalog/templates/:id/le-template.json returns 400 when host is blank", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getLeExport: async () => ({
          templateJson: JSON.stringify({ ok: true }),
          tagsCSV: "name,value\n",
        }),
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(
      `${baseUrl}${ADMIN_API_PREFIX}/catalog/templates/smart-factory/le-template.json?host=%20%20%20`,
      {
        headers: { cookie },
      },
    );
    await expectErrorEnvelope(response, {
      status: 400,
      code: "INVALID_REQUEST",
      message: "Missing host query parameter.",
      hint: "?host=<hostname-or-ip>",
    });
  });

  test("GET /api/catalog/templates/:id/le-template.json accepts a non-empty host", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getLeExport: async (_id, { host }) => ({
          templateJson: JSON.stringify({ host }),
          tagsCSV: "name,value\n",
        }),
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(
      `${baseUrl}${ADMIN_API_PREFIX}/catalog/templates/smart-factory/le-template.json?host=172.17.0.1`,
      {
        headers: { cookie },
      },
    );
    const body = (await response.json()) as { host: string };

    expect(response.status).toBe(200);
    expect(body.host).toBe("172.17.0.1");
  });

  test("GET /api/catalog/templates/:id/le-template.json forwards exposed port query params", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getLeExport: async (_id, { exposedPorts }) => ({
          templateJson: JSON.stringify(exposedPorts),
          tagsCSV: "name,value\n",
        }),
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(
      `${baseUrl}${ADMIN_API_PREFIX}/catalog/templates/smart-factory/le-template.json?host=172.17.0.1&modbusPort=5502&mqttPort=1884`,
      {
        headers: { cookie },
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ modbus: 5502, mqtt: 1884 });
  });

  test("GET /api/catalog/templates/:id/le-tags.csv streams CSV export", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getLeExport: async (_id, { host }) => ({
          templateJson: JSON.stringify({ host }),
          tagsCSV: "name,value\nmotor.speed,42\n",
        }),
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(
      `${baseUrl}${ADMIN_API_PREFIX}/catalog/templates/smart-factory/le-tags.csv?host=172.17.0.1`,
      {
        headers: { cookie },
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain("smart-factory-tags.csv");
    expect(await response.text()).toBe("name,value\nmotor.speed,42\n");
  });

  test("GET /api/catalog/models/:name/yaml returns YAML content", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getModelYaml: async (name) => `name: ${name}\nkind: model\n`,
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/catalog/models/motor/yaml`, {
      headers: { cookie },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/yaml");
    expect(await response.text()).toBe("name: motor\nkind: model\n");
  });

  test("GET /api/catalog/templates/:id/yaml returns YAML content", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        getTemplateYaml: async (id) => `id: ${id}\nkind: template\n`,
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(
      `${baseUrl}${ADMIN_API_PREFIX}/catalog/templates/smart-factory/yaml`,
      {
        headers: { cookie },
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/yaml");
    expect(await response.text()).toBe("id: smart-factory\nkind: template\n");
  });

  test("GET /api/ws returns 503 when websocket support is disabled", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/ws`, {
      headers: { cookie },
    });

    expect(response.status).toBe(503);
    expect(await response.text()).toBe("WebSocket not available");
  });

  test("integration target responses expose token presence only", async () => {
    const previousHome = Bun.env["MIRAVO_HOME"];
    const home = await mkdtemp(join(tmpdir(), "miravo-admin-targets-"));
    Bun.env["MIRAVO_HOME"] = home;
    try {
      const { baseUrl } = await startTestServer({ state: "running" }, handles);
      const cookie = await loginAndGetCookie(baseUrl);

      const createResponse = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/integrations/le/targets`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          label: "DFD-1",
          hostname: "le.example.local",
          apiToken: "secret-token",
          sourceHostname: "miravo.local",
        }),
      });
      const created = (await createResponse.json()) as { id: string; apiTokenSet: boolean };

      const detailResponse = await fetch(
        `${baseUrl}${ADMIN_API_PREFIX}/integrations/le/targets/${created.id}`,
        {
          headers: { cookie },
        },
      );
      const detail = (await detailResponse.json()) as { apiToken?: string; apiTokenSet: boolean };

      const listResponse = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/integrations/le/targets`, {
        headers: { cookie },
      });
      const list = (await listResponse.json()) as {
        targets: readonly { readonly apiToken?: string; readonly apiTokenSet: boolean }[];
      };
      using connectionTestSpy = spyOn(leConnection, "testLeConnection").mockResolvedValue({
        connected: true,
        hostname: "le.example.local",
        sourceHostname: "miravo.local",
      });
      const testResponse = await fetch(
        `${baseUrl}${ADMIN_API_PREFIX}/integrations/le/targets/test`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            targetId: created.id,
            hostname: "le.example.local",
            sourceHostname: "miravo.local",
          }),
        },
      );

      expect(createResponse.status).toBe(201);
      expect(testResponse.status).toBe(200);
      expect(created.apiTokenSet).toBe(true);
      expect(detail.apiToken).toBeUndefined();
      expect(detail.apiTokenSet).toBe(true);
      expect(list.targets[0]?.apiToken).toBeUndefined();
      expect(list.targets[0]?.apiTokenSet).toBe(true);
      expect(connectionTestSpy).toHaveBeenCalledWith({
        hostname: "le.example.local",
        apiToken: "secret-token",
        sourceHostname: "miravo.local",
      });
    } finally {
      if (previousHome === undefined) {
        delete Bun.env["MIRAVO_HOME"];
      } else {
        Bun.env["MIRAVO_HOME"] = previousHome;
      }
      await rm(home, { recursive: true, force: true });
    }
  });

  test.each(["apply", "cleanup"])(
    "POST /integrations/le/%s/stream returns SSE passthrough",
    async (operation) => {
      const { baseUrl } = await startTestServer({ state: "running" }, handles);
      const cookie = await loginAndGetCookie(baseUrl);

      const response = await fetch(
        `${baseUrl}${ADMIN_API_PREFIX}/integrations/le/${operation}/stream`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ targetId: "env-1", templateId: "smart-factory" }),
        },
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      expect(await response.text()).toContain("event: error");
    },
  );

  test("integration planning routes fall back to a default content catalog when none is configured", async () => {
    const previousHome = Bun.env["MIRAVO_HOME"];
    const isolatedHome = await mkdtemp(join(tmpdir(), "miravo-admin-default-catalog-"));
    Bun.env["MIRAVO_HOME"] = isolatedHome;
    try {
      const port = await reservePort();
      const mock = createMockAdminEngine("running", 1000);
      mock.setAvailableAdapters([
        {
          name: "mqtt",
          enabled: true,
          pending: false,
          boundPort: 51234,
          config: { embedded: true, port: 0 },
        },
      ]);
      mock.setLoadedTemplates([
        {
          templateId: "smart-factory",
          templateName: "Smart Factory",
          templatePath: resolve(
            import.meta.dir,
            "../../../content/templates/smart-factory/smart-factory.miravo.yaml",
          ),
          assetIds: ["smart-factory-compressor-001"],
          models: [],
          areas: [],
          pipes: [],
          connections: [],
        },
      ]);
      const applyTemplateIds: string[] = [];
      const applyEndpointPorts: number[] = [];
      const cleanupTemplateIds: string[] = [];
      using getTargetSpy = spyOn(leTargets, "getTarget").mockResolvedValue({
        id: "env-1",
        integrationId: leTargets.DEFAULT_INTEGRATION_ID,
        label: "Detroit",
        hostname: "le-host",
        apiToken: "token",
        sourceHostname: "miravo-host",
      });
      using checkAuthSpy = spyOn(LEClient.prototype, "checkAuth").mockResolvedValue();
      using probeHubSpy = spyOn(LEDeviceHub.prototype, "listDriverGroups").mockResolvedValue([]);
      using buildApplyPlanSpy = spyOn(leApply, "buildApplyPlan").mockImplementation(
        async (_hub, _dt, desired, opts) => {
          applyTemplateIds.push(opts.templateId);
          applyEndpointPorts.push(desired.devices[0]?.endpoint.port ?? 0);
          return {
            plan: {
              sourceMode: "static",
              targetHost: "le-host",
              sourceHostname: "miravo-host",
              scope: opts.scope,
              filters: opts.filters,
              entries: [],
            },
            snapshot: {} as never,
          };
        },
      );
      using buildCleanupPlanSpy = spyOn(leCleanup, "buildCleanupPlan").mockImplementation(
        async (_hub, _dt, opts) => {
          cleanupTemplateIds.push(opts.templateId);
          return {
            plan: {
              sourceMode: "managed",
              targetHost: "le-host",
              sourceHostname: undefined,
              scope: opts.scope,
              filters: opts.filters,
              entries: [],
            },
            snapshot: {} as never,
          };
        },
      );

      const handle = startAdminServer({
        engine: mock.engine,
        network: { host: "127.0.0.1", port, tickIntervalMs: 1000 },
        protocols: { getLastTickProgressAt: () => mock.getLastTickProgressAt() },
        auth: testAuth(),
      });
      handles.push(handle);

      const baseUrl = serverBaseUrl(handle.endpoint);
      const cookie = await loginAndGetCookie(baseUrl);
      const applyResponse = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/integrations/le/plan`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          targetId: "env-1",
          templateId: "smart-factory",
          protocol: "mqtt",
        }),
      });
      const cleanupResponse = await fetch(
        `${baseUrl}${ADMIN_API_PREFIX}/integrations/le/cleanup/plan`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            targetId: "env-1",
            templateId: "smart-factory",
          }),
        },
      );

      expect(getTargetSpy).toHaveBeenCalledTimes(2);
      expect(checkAuthSpy).toHaveBeenCalledTimes(2);
      expect(probeHubSpy).toHaveBeenCalledTimes(2);
      expect(buildApplyPlanSpy).toHaveBeenCalledTimes(1);
      expect(buildCleanupPlanSpy).toHaveBeenCalledTimes(1);
      expect(applyResponse.status).toBe(200);
      expect(cleanupResponse.status).toBe(200);
      const applyPlanBody = (await applyResponse.json()) as Record<string, unknown>;
      expect(applyPlanBody["plan"]).toBeDefined();
      expect(applyPlanBody["portDecisions"]).toBeUndefined();
      expect(applyTemplateIds).toEqual(["smart-factory"]);
      expect(applyEndpointPorts).toEqual([51234]);
      expect(cleanupTemplateIds).toEqual(["smart-factory"]);
    } finally {
      if (previousHome === undefined) {
        delete Bun.env["MIRAVO_HOME"];
      } else {
        Bun.env["MIRAVO_HOME"] = previousHome;
      }
      await rm(isolatedHome, { recursive: true, force: true });
    }
  });

  test("integration apply and cleanup use the configured content catalog", async () => {
    const catalogDir = await mkdtemp(join(tmpdir(), "miravo-admin-catalog-"));
    try {
      const cwd = join(catalogDir, "cwd");
      const bundleRoot = join(catalogDir, "home", "templates", "review-catalog");
      await mkdir(cwd, { recursive: true });
      await mkdir(bundleRoot, { recursive: true });
      await Bun.write(
        join(bundleRoot, "review-catalog.miravo.yaml"),
        `kind: MiravoTemplate
version: "1"
name: "Review Catalog"
namespace:
  enterprise: test
  site: review
areas:
  - name: area-1
    lines:
      - name: line-1
        assets:
          - model: centrifugal-pump
            count: 1
`,
      );
      await Bun.write(
        join(bundleRoot, "centrifugal-pump.asset.yaml"),
        Bun.file(resolve(import.meta.dir, "../../../content/models/centrifugal-pump.asset.yaml")),
      );

      const applyTemplateIds: string[] = [];
      const cleanupTemplateIds: string[] = [];
      using getTargetSpy = spyOn(leTargets, "getTarget").mockResolvedValue({
        id: "env-1",
        integrationId: leTargets.DEFAULT_INTEGRATION_ID,
        label: "Detroit",
        hostname: "le-host",
        apiToken: "token",
        sourceHostname: "miravo-host",
      });
      using checkAuthSpy = spyOn(LEClient.prototype, "checkAuth").mockResolvedValue();
      using probeHubSpy = spyOn(LEDeviceHub.prototype, "listDriverGroups").mockResolvedValue([]);
      using buildApplyPlanSpy = spyOn(leApply, "buildApplyPlan").mockImplementation(
        async (_hub, _dt, _desired, opts) => {
          applyTemplateIds.push(opts.templateId);
          return {
            plan: {
              sourceMode: "static",
              targetHost: "le-host",
              sourceHostname: "miravo-host",
              scope: opts.scope,
              filters: opts.filters,
              entries: [],
            },
            snapshot: {} as never,
          };
        },
      );
      using executePlanSpy = spyOn(leApply, "executePlan").mockImplementation(async () => ({
        plan: {
          sourceMode: "static",
          targetHost: "le-host",
          sourceHostname: "miravo-host",
          scope: [],
          filters: {},
          entries: [],
        },
        applied: 0,
        failed: 0,
        failedEntries: [],
      }));
      using buildCleanupPlanSpy = spyOn(leCleanup, "buildCleanupPlan").mockImplementation(
        async (_hub, _dt, opts) => {
          cleanupTemplateIds.push(opts.templateId);
          return {
            plan: {
              sourceMode: "managed",
              targetHost: "le-host",
              sourceHostname: undefined,
              scope: opts.scope,
              filters: opts.filters,
              entries: [{ action: "delete", resourceType: "device", name: "dev-1" }],
            },
            snapshot: {
              deviceById: new Map(),
              modelById: new Map(),
              instanceById: new Map(),
              deviceByName: new Map(),
              modelByName: new Map(),
              instanceByName: new Map(),
            },
          };
        },
      );
      using executeCleanupSpy = spyOn(leCleanup, "executeCleanup").mockImplementation(async () => ({
        plan: {
          sourceMode: "managed",
          targetHost: "le-host",
          sourceHostname: undefined,
          scope: [],
          filters: {},
          entries: [{ action: "delete", resourceType: "device", name: "dev-1" }],
        },
        deleted: 0,
        failed: 0,
        failedEntries: [],
      }));
      using appendOperationSpy = spyOn(
        leOperations,
        "appendIntegrationOperation",
      ).mockImplementation(async () => {});

      const { baseUrl } = await startTestServer(
        {
          state: "running",
          loadedTemplates: [
            {
              templateId: "review-catalog",
              templateName: "Review Catalog",
              templatePath: join(bundleRoot, "review-catalog.miravo.yaml"),
              assetIds: ["centrifugal-pump-001"],
              models: [],
              areas: [],
              pipes: [],
              connections: [],
            },
          ],
          contentCatalog: new ContentCatalog({
            cwd,
            miravoHome: join(catalogDir, "home"),
          }),
        },
        handles,
      );
      const cookie = await loginAndGetCookie(baseUrl);

      const applyResponse = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/integrations/le/apply`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          targetId: "env-1",
          templateId: "review-catalog",
          protocol: "mqtt",
        }),
      });
      const cleanupResponse = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/integrations/le/cleanup`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          targetId: "env-1",
          templateId: "review-catalog",
        }),
      });

      expect(getTargetSpy).toHaveBeenCalledTimes(2);
      expect(checkAuthSpy).toHaveBeenCalledTimes(2);
      expect(probeHubSpy).toHaveBeenCalledTimes(2);
      expect(buildApplyPlanSpy).toHaveBeenCalledTimes(1);
      expect(executePlanSpy).toHaveBeenCalledTimes(1);
      expect(buildCleanupPlanSpy).toHaveBeenCalledTimes(1);
      expect(executeCleanupSpy).toHaveBeenCalledTimes(1);
      expect(appendOperationSpy).toHaveBeenCalledTimes(2);
      expect(applyResponse.status).toBe(200);
      expect(cleanupResponse.status).toBe(200);
      expect(applyTemplateIds).toEqual(["review-catalog"]);
      expect(cleanupTemplateIds).toEqual(["review-catalog"]);
    } finally {
      await rm(catalogDir, { recursive: true, force: true });
    }
  });

  test("/api/readyz includes factoryName and processId when provided", async () => {
    const port = await reservePort();
    const mock = createMockAdminEngine("running", 1000);
    const handle = startAdminServer({
      engine: mock.engine,
      network: { host: "127.0.0.1", port, tickIntervalMs: 1000 },
      protocols: { getLastTickProgressAt: () => mock.getLastTickProgressAt() },
      auth: testAuth(),
      factoryName: "test-daemon",
      processId: "run-abc-123",
    });
    handles.push(handle);
    const baseUrl = serverBaseUrl(handle.endpoint);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body["factoryName"]).toBe("test-daemon");
    expect(body["processId"]).toBe("run-abc-123");
  });

  test("/api/readyz omits factoryName and processId when not provided", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/readyz`);
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body["factoryName"]).toBeUndefined();
    expect(body["processId"]).toBeUndefined();
  });

  test("POST /api/shutdown calls requestShutdown callback and returns 200", async () => {
    const { baseUrl, getShutdownReason } = await startShutdownTestServer(handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ reason: "miravo stop" }),
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body["status"]).toBe("shutting_down");
    expect(getShutdownReason()).toBe("miravo stop");
  });

  test("POST /api/shutdown still delivers its response when shutdown stops the server at once", async () => {
    const port = await reservePort();
    const mock = createMockAdminEngine("running", 1000);
    let stopped: Promise<void> = Promise.resolve();
    const handle = startAdminServer({
      engine: mock.engine,
      network: { host: "127.0.0.1", port, tickIntervalMs: 1000 },
      protocols: { getLastTickProgressAt: () => mock.getLastTickProgressAt() },
      auth: testAuth(),
      requestShutdown: () => {
        stopped = handle.stop();
      },
    });
    const baseUrl = serverBaseUrl(handle.endpoint);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ reason: "miravo stop" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "shutting_down" });
    await stopped;
  });

  test("POST /api/shutdown uses default reason when body is empty", async () => {
    const { baseUrl, getShutdownReason } = await startShutdownTestServer(handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
    });
    expect(response.status).toBe(200);
    expect(getShutdownReason()).toBe("remote shutdown request");
  });

  test("GET /api/shutdown returns 405", async () => {
    const port = await reservePort();
    const mock = createMockAdminEngine("running", 1000);
    const handle = startAdminServer({
      engine: mock.engine,
      network: { host: "127.0.0.1", port, tickIntervalMs: 1000 },
      protocols: { getLastTickProgressAt: () => mock.getLastTickProgressAt() },
      auth: testAuth(),
      requestShutdown: () => {},
    });
    handles.push(handle);
    const baseUrl = serverBaseUrl(handle.endpoint);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/shutdown`, {
      headers: { cookie },
    });
    await expectErrorEnvelope(response, {
      status: 405,
      code: "INVALID_REQUEST",
      message: "Method Not Allowed.",
      hint: "POST",
    });
    expect(response.headers.get("allow")).toBe("POST");
  });

  test("POST /api/shutdown returns 501 when requestShutdown not provided", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
    });
    await expectErrorEnvelope(response, {
      status: 501,
      code: "INTERNAL_ERROR",
      message: "Shutdown not available.",
      hint: "does not support remote shutdown",
    });
  });

  test("POST /api/shutdown requires auth", async () => {
    const { baseUrl } = await startShutdownTestServer(handles);
    const noAuth = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    await expectErrorEnvelope(noAuth, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized.",
      hint: "Valid session or Basic Auth required.",
    });
    const cookie = await loginAndGetCookie(baseUrl);
    const withAuth = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
    });
    expect(withAuth.status).toBe(200);
  });

  test("POST /api/auth/login returns 200 with valid credentials", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "testpass" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; changePassword: boolean };
    expect(body.ok).toBe(true);
    expect(body.changePassword).toBe(false);
    expect(res.headers.get("set-cookie")).toContain("miravo_session=");
  });

  test("POST /api/auth/login returns 401 with invalid credentials", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    await expectErrorEnvelope(res, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Invalid credentials.",
      hint: "Check username and password.",
    });
  });

  test("PUT /api/auth/password returns change password errors", async () => {
    const { baseUrl } = await startTestServer(
      {
        state: "running",
        auth: {
          ...testAuth(),
          changePassword: async () => {
            throw new MiravoError(
              "MIRAVO_ADMIN_PASSWORD controls the admin password.",
              "Update MIRAVO_ADMIN_PASSWORD and restart Miravo.",
            );
          },
        },
      },
      handles,
    );
    const cookie = await loginAndGetCookie(baseUrl);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/password`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ oldPassword: "testpass", newPassword: "newpass" }),
    });
    await expectErrorEnvelope(res, {
      status: 400,
      code: "INVALID_REQUEST",
      message: "MIRAVO_ADMIN_PASSWORD controls the admin password.",
      hint: "Update MIRAVO_ADMIN_PASSWORD and restart Miravo.",
    });
  });

  test("GET /api/auth/status returns authenticated with valid session", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/status`, { headers: { cookie } });
    const body = (await res.json()) as { authenticated: boolean; username?: string };
    expect(body.authenticated).toBe(true);
    expect(body.username).toBe("admin");
  });

  test("GET /api/auth/status returns authenticated with valid Basic Auth", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/status`, {
      headers: { authorization: basicAuthHeader() },
    });
    const body = (await res.json()) as { authenticated: boolean; username?: string };
    expect(body.authenticated).toBe(true);
    expect(body.username).toBe("admin");
  });

  test("GET /api/auth/status returns unauthenticated without session", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/status`);
    const body = (await res.json()) as { authenticated: boolean };
    expect(body.authenticated).toBe(false);
  });

  test("GET /api/bootstrap returns unauthenticated without session", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`);
    expect(res.status).toBe(200);
    const parsed = ConsoleBootstrapResponseSchema.safeParse(await res.json());
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ authenticated: false });
  });

  test("GET /api/bootstrap returns auth plus canonical runtime snapshot with valid session", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const parsed = ConsoleBootstrapResponseSchema.safeParse(await res.json());
    expect(parsed.success).toBe(true);
    if (!parsed.success || !parsed.data.authenticated) {
      throw new Error("Expected authenticated bootstrap payload.");
    }
    expect(parsed.data.username).toBe("admin");
    expect(parsed.data.runtime.metrics.core.state).toBe("running");
    expect(Array.isArray(parsed.data.runtime.templates)).toBe(true);
    expect(typeof parsed.data.runtime.revision).toBe("number");
  });

  test("GET /api/bootstrap returns auth plus canonical runtime snapshot with valid Basic Auth", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`, {
      headers: { authorization: basicAuthHeader() },
    });
    expect(res.status).toBe(200);
    const parsed = ConsoleBootstrapResponseSchema.safeParse(await res.json());
    expect(parsed.success).toBe(true);
    if (!parsed.success || !parsed.data.authenticated) {
      throw new Error("Expected authenticated bootstrap payload.");
    }
    expect(parsed.data.username).toBe("admin");
    expect(parsed.data.runtime.metrics.core.state).toBe("running");
  });

  test("view token: opens /api/ws read-only, is refused when wrong, and unlocks no HTTP route", async () => {
    const { baseUrl } = await startTestServer({ state: "running", ws: true }, handles);
    const bootstrapResponse = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`, {
      headers: { authorization: basicAuthHeader() },
    });
    const bootstrap = ConsoleBootstrapResponseSchema.parse(await bootstrapResponse.json());
    if (!bootstrap.authenticated) throw new Error("Expected authenticated bootstrap payload.");
    const viewToken = bootstrap.viewToken;
    expect(viewToken).toMatch(/^[0-9a-f]{32}$/);

    const anonymous = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`);
    expect(await anonymous.json()).toEqual({ authenticated: false });

    const httpWsUrl = `${baseUrl}${ADMIN_API_PREFIX}/ws`;
    const wsUrl = httpWsUrl.replace("http", "ws");
    const socket = new WebSocket(`${wsUrl}?token=${viewToken}`);
    const first = await new Promise<string>((resolve, reject) => {
      socket.onmessage = (event) => resolve(String(event.data));
      socket.onerror = () => reject(new Error("token upgrade refused"));
    });
    socket.close();
    expect((JSON.parse(first) as { type: string }).type).toBe("runtime:snapshot");

    await expectErrorEnvelope(await fetch(`${httpWsUrl}?token=${"0".repeat(32)}`), {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized.",
    });
    await expectErrorEnvelope(await fetch(httpWsUrl), {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized.",
    });
    await expectErrorEnvelope(
      await fetch(`${baseUrl}${ADMIN_API_PREFIX}/state?token=${viewToken}`),
      { status: 401, code: "UNAUTHORIZED", message: "Unauthorized." },
    );
  });

  test("GET /api/templates lists loaded templates", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const cookie = await loginAndGetCookie(baseUrl);

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/templates`, {
      headers: { cookie },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  test("GET /api/state requires auth", async () => {
    const { baseUrl } = await startTestServer({ state: "running" }, handles);
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/state`);
    await expectErrorEnvelope(res, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized.",
      hint: "Valid session or Basic Auth required.",
    });
  });
});

describeIfTcp("anonymous mode (--no-auth)", () => {
  const handles: Array<{ stop: () => Promise<void> }> = [];
  afterEach(async () => {
    for (const h of handles) await h.stop();
    handles.length = 0;
  });

  async function startAnonServer() {
    const port = await reservePort();
    const mock = createMockAdminEngine("running", 1000);
    const handle = startAdminServer({
      engine: mock.engine,
      network: { host: "127.0.0.1", port, tickIntervalMs: 1000 },
      protocols: { getLastTickProgressAt: () => mock.getLastTickProgressAt() },
      auth: { ...testAuth(), anonymousMode: true },
    });
    handles.push(handle);
    return { baseUrl: serverBaseUrl(handle.endpoint) };
  }

  test("GET /api/bootstrap returns authenticated:true without a session cookie", async () => {
    const { baseUrl } = await startAnonServer();
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`);
    expect(res.status).toBe(200);
    const parsed = ConsoleBootstrapResponseSchema.safeParse(await res.json());
    expect(parsed.success).toBe(true);
    if (!parsed.success || !parsed.data.authenticated) {
      throw new Error("Expected authenticated bootstrap payload.");
    }
    expect(parsed.data.username).toBe("anonymous");
    expect(parsed.data.viewToken).toBeUndefined();
    expect(parsed.data.runtime.metrics.core.state).toBe("running");
  });

  test("GET /api/state succeeds without a session cookie", async () => {
    const { baseUrl } = await startAnonServer();
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/state`);
    expect(res.status).toBe(200);
  });

  test("POST /api/auth/login succeeds with any credentials", async () => {
    const { baseUrl } = await startAnonServer();
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "whoever", password: "anything" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; changePassword: boolean };
    expect(body.ok).toBe(true);
    expect(body.changePassword).toBe(false);
  });

  test("GET /api/auth/status returns authenticated:true without a session cookie", async () => {
    const { baseUrl } = await startAnonServer();
    const res = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/status`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { authenticated: boolean; username?: string };
    expect(body.authenticated).toBe(true);
    expect(body.username).toBe("anonymous");
  });
});
