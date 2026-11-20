import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEngine, type Engine } from "@miravo/core";
import { ConsoleBootstrapResponseSchema, WSMessageSchema } from "@miravo/shared";
import { ADMIN_API_PREFIX, type ErrorCode, ErrorEnvelopeSchema } from "@miravo/shared/admin";
import { startAdminServer } from "./admin-server.ts";
import { createSessionStore } from "./session-store.ts";
import { isLoopbackHost, isLoopbackPeer } from "./view-control.ts";

const COMMANDS = `${ADMIN_API_PREFIX}/view/commands`;
const FILE_ORIGIN = "null";

function createPumpEngine(): Engine {
  const engine = createEngine({
    factoryName: "view-control",
    seed: 1,
    tickIntervalMs: 60000,
    maxStepS: 60,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "pump" },
    parameters: { target: { type: "float", default: 5, min: 0, max: 10 } },
    members: {
      command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: false },
      pressure: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: { type: "step", values: [100], interval: 1 },
      },
    },
    faults: [
      {
        name: "jam",
        trigger: { rate_per_hour: 0 },
        effects: { pressure: { offset: 80 } },
        precursor: { duration_s: 100, effects: { pressure: { offset: 40 } } },
      },
    ],
  });
  engine.runtime.spawn("pump", 1);
  return engine;
}

describe("external-view control token", () => {
  const stops: Array<() => Promise<void>> = [];
  let home: string;
  let previousHome: string | undefined;
  beforeEach(() => {
    previousHome = Bun.env["MIRAVO_HOME"];
    home = mkdtempSync(join(tmpdir(), "miravo-view-control-"));
    Bun.env["MIRAVO_HOME"] = home;
  });
  afterEach(async () => {
    while (stops.length > 0) await stops.pop()?.();
    if (previousHome === undefined) delete Bun.env["MIRAVO_HOME"];
    else Bun.env["MIRAVO_HOME"] = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  function start(options?: { anonymous?: boolean; host?: string; engine?: Engine }) {
    const engine = options?.engine ?? createPumpEngine();
    const handle = startAdminServer({
      engine,
      network: { host: options?.host ?? "127.0.0.1", port: 0, tickIntervalMs: 60000 },
      protocols: { getLastTickProgressAt: () => performance.now() },
      ws: { bus: engine.bus },
      auth: {
        verifyPassword: async (password: string) => password === "testpass",
        isDefaultPassword: false,
        sessionStore: createSessionStore(),
        changePassword: async () => {},
        anonymousMode: options?.anonymous === true,
      },
    });
    stops.push(() => handle.stop());
    const baseUrl = `http://127.0.0.1:${new URL(handle.endpoint).port}`;
    return { engine, baseUrl };
  }

  async function bootstrap(baseUrl: string, cookie?: string) {
    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/bootstrap`, {
      headers: cookie ? { cookie } : {},
    });
    return ConsoleBootstrapResponseSchema.parse(await response.json());
  }

  async function login(baseUrl: string): Promise<string> {
    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "testpass" }),
    });
    return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  }

  async function controlToken(baseUrl: string, anonymous: boolean): Promise<string> {
    const body = await bootstrap(baseUrl, anonymous ? undefined : await login(baseUrl));
    if (!body.authenticated) throw new Error("bootstrap was not authenticated");
    return body.controlToken;
  }

  function send(baseUrl: string, headers: Record<string, string>, command: unknown) {
    return fetch(`${baseUrl}${COMMANDS}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(command),
    });
  }

  async function expectError(response: Response, status: number, code: ErrorCode): Promise<void> {
    expect(response.status).toBe(status);
    expect(ErrorEnvelopeSchema.parse(await response.json()).code).toBe(code);
  }

  const setTarget = (value: number) => ({
    type: "setParameter",
    assetId: "pump-001",
    parameter: "target",
    value,
  });

  for (const anonymous of [false, true]) {
    const mode = anonymous ? "auth off" : "auth on";

    test(`${mode}: a file-origin page writes through the command executor`, async () => {
      const { baseUrl, engine } = start({ anonymous });
      const body = await bootstrap(baseUrl, anonymous ? undefined : await login(baseUrl));
      if (!body.authenticated) throw new Error("expected an authenticated bootstrap");
      expect(body.runtime.controlTokenRequired).toBe(!anonymous);
      const token = body.controlToken;
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      const socket = new WebSocket(
        `${baseUrl.replace(/^http/, "ws")}${ADMIN_API_PREFIX}/ws${body.viewToken ? `?token=${body.viewToken}` : ""}`,
      );
      try {
        const snapshot = await new Promise<unknown>((resolve, reject) => {
          socket.onmessage = (event) => resolve(JSON.parse(String(event.data)));
          socket.onerror = () => reject(new Error("View WebSocket failed"));
        });
        const message = WSMessageSchema.parse(snapshot);
        if (message.type !== "runtime:snapshot") throw new Error("expected a runtime snapshot");
        expect(message.snapshot.controlTokenRequired).toBe(!anonymous);
      } finally {
        socket.close();
      }

      const response = await send(
        baseUrl,
        { ...(!anonymous ? { authorization: `Bearer ${token}` } : {}), origin: FILE_ORIGIN },
        setTarget(7),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe(FILE_ORIGIN);
      expect(response.headers.get("vary")).toBe("Origin");
      expect(await response.json()).toMatchObject({ success: true, command: "setParameter" });
      expect(engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(7);
    });

    if (anonymous) continue;

    test(`${mode}: missing and wrong tokens are 401 and change nothing`, async () => {
      const { baseUrl, engine } = start({ anonymous });
      const headers = { origin: FILE_ORIGIN };

      const missing = await send(baseUrl, headers, setTarget(9));
      expect(missing.headers.get("access-control-allow-origin")).toBe(FILE_ORIGIN);
      await expectError(missing, 401, "VIEW_TOKEN_MISSING");
      await expectError(
        await send(baseUrl, { ...headers, authorization: "Bearer nope" }, setTarget(9)),
        401,
        "VIEW_TOKEN_INVALID",
      );
      expect(engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(5);
    });
  }

  test("view commands preserve gradual fault injection instead of activating immediately", async () => {
    const { baseUrl, engine } = start({ anonymous: true });
    const response = await send(
      baseUrl,
      { origin: FILE_ORIGIN },
      {
        type: "triggerFault",
        assetId: "pump-001",
        fault: "jam",
        gradual: true,
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      command: "triggerFault",
      data: { precursorDurationSeconds: 100 },
    });
    expect(engine.runtime.getAsset("pump-001")?.activeFaults.size).toBe(0);
  });

  test("auth on: the read-only view token does not authorize commands", async () => {
    const { baseUrl, engine } = start();
    const body = await bootstrap(baseUrl, await login(baseUrl));
    if (!body.authenticated || !body.viewToken) throw new Error("expected a view token");

    await expectError(
      await send(baseUrl, { authorization: `Bearer ${body.viewToken}` }, setTarget(9)),
      401,
      "VIEW_TOKEN_INVALID",
    );
    expect(engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(5);
  });

  test("the control token authorizes no other admin route", async () => {
    const { baseUrl } = start();
    const token = await controlToken(baseUrl, false);

    const state = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/state`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(state.status).toBe(401);
    const commands = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(setTarget(9)),
    });
    expect(commands.status).toBe(401);
  });

  test("structural commands are 400 and a model-limit rejection leaves state unchanged", async () => {
    const { baseUrl, engine } = start({ anonymous: true });
    const headers = {
      authorization: `Bearer ${await controlToken(baseUrl, true)}`,
      origin: FILE_ORIGIN,
    };

    for (const command of [
      { type: "removeAsset", assetId: "pump-001" },
      { type: "resetFactory" },
      { type: "pause" },
      { type: "setParameter", assetId: "pump-001" },
    ]) {
      await expectError(await send(baseUrl, headers, command), 400, "INVALID_REQUEST");
    }
    expect(engine.runtime.getAsset("pump-001")).toBeDefined();

    const rejected = await send(baseUrl, headers, setTarget(11));
    expect(await rejected.json()).toMatchObject({ success: false, command: "setParameter" });
    expect(engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(5);
  });

  test("preflight reflects any Origin with POST and the two allowed headers only", async () => {
    const { baseUrl } = start();

    const preflight = await fetch(`${baseUrl}${COMMANDS}`, {
      method: "OPTIONS",
      headers: {
        origin: FILE_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    });

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(FILE_ORIGIN);
    expect(preflight.headers.get("access-control-allow-methods")).toBe("POST");
    expect(preflight.headers.get("access-control-allow-headers")).toBe(
      "Authorization, Content-Type",
    );
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
    expect(preflight.headers.get("vary")).toBe("Origin");
    expect(preflight.headers.get("cache-control")).toBe("no-store");
  });

  test("ordinary admin routes carry no CORS headers", async () => {
    const { baseUrl } = start({ anonymous: true });

    const response = await fetch(`${baseUrl}${ADMIN_API_PREFIX}/state`, {
      headers: { origin: "http://evil.example" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  test.each([false, true])(
    "a non-loopback admin bind refuses commands (anonymous: %p)",
    async (anonymous) => {
      const { baseUrl } = start({ host: "0.0.0.0", anonymous });

      await expectError(await send(baseUrl, {}, setTarget(7)), 403, "VIEW_LOCAL_ONLY");
    },
  );

  test("auth off: a localhost page writes without a token, another website is refused", async () => {
    const { baseUrl, engine } = start({ anonymous: true });

    const local = await send(baseUrl, { origin: "http://localhost:5173" }, setTarget(6));
    expect(local.status).toBe(200);
    expect(engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(6);

    await expectError(
      await send(baseUrl, { origin: "https://evil.example" }, setTarget(9)),
      403,
      "VIEW_PEER_DENIED",
    );
    expect(engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(6);
  });

  test("a non-loopback Host header is refused before the token is read", async () => {
    const { baseUrl } = start({ anonymous: true });
    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: Number(new URL(baseUrl).port),
          path: COMMANDS,
          method: "POST",
          headers: {
            host: "evil.example",
            "content-type": "application/json",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
          );
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(setTarget(7)));
    });

    expect(result.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(JSON.parse(result.body)).code).toBe("VIEW_PEER_DENIED");
  });

  test("a restart reuses the home's private token and another home rejects it", async () => {
    const first = start();
    const token = await controlToken(first.baseUrl, false);
    await stops.pop()?.();
    const second = start();
    expect(await controlToken(second.baseUrl, false)).toBe(token);
    expect(statSync(join(home, "control-token")).mode & 0o777).toBe(0o600);
    expect(
      (await send(second.baseUrl, { authorization: `Bearer ${token}` }, setTarget(7))).status,
    ).toBe(200);
    expect(second.engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(7);

    const otherHome = mkdtempSync(join(tmpdir(), "miravo-view-other-"));
    try {
      Bun.env["MIRAVO_HOME"] = otherHome;
      const other = start();
      expect(await controlToken(other.baseUrl, false)).not.toBe(token);
      await expectError(
        await send(other.baseUrl, { authorization: `Bearer ${token}` }, setTarget(9)),
        401,
        "VIEW_TOKEN_INVALID",
      );
      expect(other.engine.runtime.getAsset("pump-001")?.parameters["target"]).toBe(5);
    } finally {
      Bun.env["MIRAVO_HOME"] = home;
      rmSync(otherHome, { recursive: true, force: true });
    }
  });

  test("auth off never persists or reveals the home's control token", async () => {
    const authOn = start();
    const homeToken = await controlToken(authOn.baseUrl, false);
    await stops.pop()?.();
    const anonymous = start({ anonymous: true });
    expect(await controlToken(anonymous.baseUrl, true)).not.toBe(homeToken);

    const fresh = mkdtempSync(join(tmpdir(), "miravo-view-anon-"));
    try {
      Bun.env["MIRAVO_HOME"] = fresh;
      start({ anonymous: true });
      expect(existsSync(join(fresh, "control-token"))).toBe(false);
    } finally {
      Bun.env["MIRAVO_HOME"] = home;
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

describe("loopback checks behind the control route", () => {
  test.each([
    ["127.0.0.1:8080", true],
    ["127.9.9.9", true],
    ["localhost:8080", true],
    ["[::1]:8080", true],
    ["127.0.0.1.evil.com", false],
    ["localhost.evil.com:8080", false],
    ["evil.example:8080", false],
    ["0.0.0.0:8080", false],
    ["[::]:8080", false],
    ["", false],
  ])("Host %p is loopback: %p", (host, expected) => {
    expect(isLoopbackHost(host)).toBe(expected);
  });

  test.each([
    ["127.0.0.1", true],
    ["::1", true],
    ["::ffff:127.0.0.1", true],
    ["10.0.0.5", false],
    ["::ffff:10.0.0.5", false],
    ["0.0.0.0", false],
    ["::", false],
    [undefined, false],
  ])("peer %p is loopback: %p", (peer, expected) => {
    expect(isLoopbackPeer(peer)).toBe(expected);
  });
});
