import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetAdminClientStateForTest } from "../lib/admin-client.ts";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { findCliCommand, resetExitCode } from "./cli-test-setup.ts";

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const originalExit = process.exit;

type HeaderValue = string | readonly string[];
type HeaderBag = Headers | readonly string[][] | Record<string, HeaderValue>;

function readHeader(headers: HeaderBag | undefined, name: string): string {
  if (!headers) {
    return "";
  }

  if (headers instanceof Headers) {
    return headers.get(name) ?? "";
  }

  if (Array.isArray(headers)) {
    return headers.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? "";
  }

  const value = Object.entries(headers as Record<string, HeaderValue>).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )?.[1];
  return typeof value === "string" ? value : (value?.[0] ?? "");
}

class FakeWebSocket {
  static assets: FakeWebSocket[] = [];
  static messages: unknown[] = [];
  static sent: unknown[] = [];

  readonly url: string;
  readonly init: string | string[] | { readonly headers?: HeaderBag } | undefined;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string | URL, init?: string | string[] | { readonly headers?: HeaderBag }) {
    this.url = String(url);
    this.init = init;
    FakeWebSocket.assets.push(this);

    queueMicrotask(() => {
      this.onopen?.(new Event("open"));
      for (const message of FakeWebSocket.messages) {
        this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
      }
      queueMicrotask(() => {
        this.onclose?.(new CloseEvent("close", { code: 1000 }));
      });
    });
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    FakeWebSocket.sent.push(JSON.parse(String(data)));
  }

  close(_code?: number, _reason?: string): void {}
}

async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const originalWrite = process.stdout.write.bind(process.stdout);
  const chunks: string[] = [];
  process.stdout.write = ((chunk: unknown, ...args: unknown[]) => {
    chunks.push(String(chunk));
    const callback = args.find((arg): arg is () => void => typeof arg === "function");
    callback?.();
    return true;
  }) as typeof process.stdout.write;
  try {
    await fn();
  } finally {
    process.stdout.write = originalWrite;
  }
  return chunks.join("");
}

beforeEach(() => {
  resetExitCode();
  resetAdminClientStateForTest();
  FakeWebSocket.assets.length = 0;
  FakeWebSocket.messages = [];
  FakeWebSocket.sent = [];
  Bun.env["MIRAVO_ADMIN_PASSWORD"] = "test-password";
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  process.exit = originalExit;
  delete Bun.env["MIRAVO_ADMIN_PASSWORD"];
  resetAdminClientStateForTest();
  resetExitCode();
});

describe("miravo logs", () => {
  test.each([
    { args: [], channels: ["faults", "lifecycle", "assets", "engine", "adapters"] },
    { args: ["--channels", "tick"], channels: ["tick"] },
  ])("subscribes to $channels for logs $args", async ({ args, channels }) => {
    const { program } = await findCliCommand("logs");
    program.exitOverride();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    process.exit = (() => {
      throw new Error("__TEST_EXIT__");
    }) as typeof process.exit;

    await program
      .parseAsync(["node", "miravo", "logs", "--admin-url", "http://127.0.0.1:8080", ...args])
      .catch(() => undefined);

    expect(FakeWebSocket.sent).toEqual([{ type: "subscribe", channels }]);
  });

  test("fails fast when --channels contains unknown names", async () => {
    const { program } = await findCliCommand("logs");
    program.exitOverride();

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error("fetch should not be called when channel parsing fails");
    }) as unknown as typeof fetch;

    try {
      await program.parseAsync([
        "node",
        "miravo",
        "logs",
        "--admin-url",
        "http://127.0.0.1:8080",
        "--channels",
        "faults,unknown",
      ]);
    } catch {}

    expect(fetchCalled).toBe(false);
    expect(process.exitCode).toBe(1);
  });

  test("uses Basic Auth for event history and websocket stream", async () => {
    const { program } = await findCliCommand("logs");
    program.exitOverride();

    let loginCalled = false;
    let eventAuthorization = "";
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/auth/login`)) {
        loginCalled = true;
        throw new Error("login should not be called");
      }
      if (url.includes(`${ADMIN_API_PREFIX}/events?limit=5`)) {
        eventAuthorization = readHeader(init?.headers, "authorization").trim();
        return Response.json({ events: [] }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    process.exit = ((code?: number) => {
      const error = new Error("__TEST_EXIT__") as Error & { readonly code?: number };
      Object.defineProperty(error, "code", { value: code });
      throw error;
    }) as typeof process.exit;

    try {
      await program.parseAsync([
        "node",
        "miravo",
        "logs",
        "--admin-url",
        "http://127.0.0.1:8080",
        "--tail",
        "5",
      ]);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("__TEST_EXIT__");
      expect((error as { readonly code?: number }).code).toBe(2);
    }

    expect(loginCalled).toBe(false);
    expect(eventAuthorization).toBe("Basic YWRtaW46dGVzdC1wYXNzd29yZA==");
    expect(FakeWebSocket.assets).toHaveLength(1);
    expect(FakeWebSocket.assets[0]?.url).toBe("ws://127.0.0.1:8080/api/ws");
    expect(
      readHeader(
        (FakeWebSocket.assets[0]?.init as { readonly headers?: HeaderBag } | undefined)?.headers,
        "authorization",
      ),
    ).toBe("Basic YWRtaW46dGVzdC1wYXNzd29yZA==");
  });

  test("filters historical tail events by selected channel", async () => {
    const { program } = await findCliCommand("logs");
    program.exitOverride();

    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/auth/login`)) {
        throw new Error("login should not be called");
      }
      if (url.includes(`${ADMIN_API_PREFIX}/events?limit=5`)) {
        return Response.json(
          {
            events: [
              {
                id: 1,
                type: "fault:triggered",
                assetId: "pump-001",
                fault: "cavitation",
                effects: {},
                tick: 1,
                simulationTime: 1,
                timestamp: 1,
              },
              {
                id: 2,
                type: "asset:created",
                assetId: "pump-002",
                assetType: "pump",
                browsePath: ["factory", "pump-002"],
                tick: 1,
                simulationTime: 1,
                timestamp: 1,
              },
            ],
          },
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    process.exit = ((code?: number) => {
      const error = new Error("__TEST_EXIT__") as Error & { readonly code?: number };
      Object.defineProperty(error, "code", { value: code });
      throw error;
    }) as typeof process.exit;

    const stdout = await captureStdout(async () => {
      try {
        await program.parseAsync([
          "node",
          "miravo",
          "logs",
          "--admin-url",
          "http://127.0.0.1:8080",
          "--tail",
          "5",
          "--channels",
          "faults",
          "--json",
        ]);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe("__TEST_EXIT__");
      }
    });

    expect(stdout).toContain('"type":"fault:triggered"');
    expect(stdout).not.toContain("asset:created");
  });

  test("--no-follow prints history and exits without opening a WebSocket", async () => {
    const { program } = await findCliCommand("logs");
    program.exitOverride();

    const paths: string[] = [];
    globalThis.fetch = (async (input) => {
      const url = String(input);
      paths.push(new URL(url).pathname);
      if (url.includes(`${ADMIN_API_PREFIX}/events?limit=50`)) {
        return Response.json({
          events: [{ type: "fault:cleared", assetId: "pump-001", fault: "cavitation" }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;

    const stdout = await captureStdout(async () => {
      await program.parseAsync([
        "node",
        "miravo",
        "logs",
        "--tail",
        "50",
        "--no-follow",
        "--json",
        "--admin-url",
        "http://127.0.0.1:8080",
      ]);
    });

    expect(process.exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      source: "history",
      event: { type: "fault:cleared", assetId: "pump-001", fault: "cavitation" },
    });
    expect(paths).toContain(`${ADMIN_API_PREFIX}/events`);
    expect(FakeWebSocket.assets).toHaveLength(0);
  });

  test("--no-follow human output formats engine events", async () => {
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();
    const { program } = await findCliCommand("logs");
    program.exitOverride();

    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.includes(`${ADMIN_API_PREFIX}/events?limit=50`)) {
        return Response.json({
          events: [
            { type: "engine:state-changed", from: "running", to: "paused" },
            { type: "template:loaded", templateId: "plant", assetCount: 3 },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const stdout = await captureStdout(async () => {
      await program.parseAsync([
        "node",
        "miravo",
        "logs",
        "--no-follow",
        "--channels",
        "engine,assets",
        "--admin-url",
        "http://127.0.0.1:8080",
      ]);
    });

    expect(stdout).toContain("[engine:state-changed]");
    expect(stdout).toContain("running → paused");
    expect(stdout).toContain("[template:loaded] plant · 3 assets");
  });

  test("--json live lines use the same type-discriminated shape as history", async () => {
    const { program } = await findCliCommand("logs");
    program.exitOverride();

    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    process.exit = (() => {
      throw new Error("__TEST_EXIT__");
    }) as typeof process.exit;
    FakeWebSocket.messages = [
      {
        type: "runtime:event",
        revision: 1,
        event: { kind: "asset:created", id: "pump-002", assetType: "pump", browsePath: ["f"] },
      },
      {
        type: "runtime:event",
        revision: 2,
        event: { kind: "engine:state", from: "running", to: "paused" },
      },
      {
        type: "runtime:event",
        revision: 3,
        event: { kind: "template:unloaded", templateId: "plant", assetCount: 3 },
      },
    ];

    const stdout = await captureStdout(async () => {
      await program
        .parseAsync(["node", "miravo", "logs", "--json", "--admin-url", "http://127.0.0.1:8080"])
        .catch(() => undefined);
    });

    const lines = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      {
        source: "live",
        event: { type: "asset:created", assetId: "pump-002", assetType: "pump", browsePath: ["f"] },
      },
      { source: "live", event: { type: "engine:state-changed", from: "running", to: "paused" } },
      {
        source: "live",
        event: { type: "template:unloaded", templateId: "plant", assetCount: 3 },
      },
    ]);
  });

  test("follow mode leaves no SIGINT/SIGTERM handlers after the stream ends", async () => {
    const { program } = await findCliCommand("logs");
    program.exitOverride();

    const baselineSigint = process.listenerCount("SIGINT");
    const baselineSigterm = process.listenerCount("SIGTERM");

    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    process.exit = ((code?: number) => {
      const error = new Error("__TEST_EXIT__") as Error & { readonly code?: number };
      Object.defineProperty(error, "code", { value: code });
      throw error;
    }) as typeof process.exit;

    try {
      await program.parseAsync(["node", "miravo", "logs", "--admin-url", "http://127.0.0.1:8080"]);
    } catch {}

    expect(process.listenerCount("SIGINT")).toBe(baselineSigint);
    expect(process.listenerCount("SIGTERM")).toBe(baselineSigterm);

    process.exitCode = 0;
    process.emit("SIGINT");
    expect(process.exitCode).toBe(0);
  });
});
