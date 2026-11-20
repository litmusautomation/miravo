import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import type { DetachedRuntimeRecord } from "../lib/detached-runtime.ts";
import { writeDetachedRuntime } from "../lib/detached-runtime.ts";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { findCliCommand, resetExitCode, runCliCommand } from "./cli-test-setup.ts";

beforeEach(resetExitCode);

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;
let testHome: string;

function makeRuntime(overrides: Partial<DetachedRuntimeRecord> = {}): DetachedRuntimeRecord {
  return {
    pid: process.pid,
    adminPort: 8080,
    adminHost: "127.0.0.1",
    processId: "run-123",
    hostname: hostname(),
    startedAt: "2026-04-19T10:00:00Z",
    name: "test-sim",
    templatePath: "/tmp/test.miravo.yaml",
    ...overrides,
  };
}

function mockStatusApi(adapters: unknown[] = []): void {
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
      return Response.json({ status: "ok", processId: "run-123" }, { status: 200 });
    }
    if (url.endsWith(`${ADMIN_API_PREFIX}/auth/login`)) {
      throw new Error("login should not be called");
    }
    if (url.endsWith(`${ADMIN_API_PREFIX}/metrics`)) {
      return Response.json({
        factoryName: "test-sim",
        core: {
          state: "running",
          tickCount: 12,
          uptimeMs: 1200,
          actualTicksPerSecond: 1,
          simulationTimeSeconds: 12,
          assetCount: 1,
          memberValueCount: 4,
          quarantinedAssetCount: 0,
          engineErrorsCount: 0,
          tickOverrunsCount: 0,
          circuitBreakerTripsCount: 0,
        },
        fleet: {
          modelBreakdown: [{ model: "pump", count: 1 }],
          lifecycleBreakdown: { running: 1 },
          activeFaultCount: 0,
          faultBreakdown: [],
        },
        adapters,
      });
    }
    if (url.endsWith(`${ADMIN_API_PREFIX}/bootstrap`)) {
      return Response.json({ authenticated: false });
    }
    if (url.endsWith(`${ADMIN_API_PREFIX}/templates`)) {
      return Response.json([
        {
          templateId: "smart-factory",
          templateName: "Smart Factory",
          templatePath: "/tmp/smart-factory.miravo.yaml",
          assetIds: ["pump-001"],
          models: ["pump"],
          areas: [{ name: "utilities", lines: ["water", "air"] }],
          pipes: [],
          connections: [],
        },
      ]);
    }
    if (url.endsWith(`${ADMIN_API_PREFIX}/state`)) {
      expect((init?.headers as Record<string, string>)?.["authorization"]).toBe(
        "Basic YWRtaW46YWRtaW4=",
      );
      return Response.json({
        factoryName: "test-sim",
        models: [
          {
            name: "pump",
            memberCount: 4,
            faultCount: 0,
            faultNames: [],
            hasLifecycle: true,
          },
        ],
        assets: [
          {
            id: "pump-001",
            model: "pump",
            browsePath: ["site", "line", "pump-001"],
            lifecycleStage: "running",
            operatingHours: 1,
            activeFaults: [],
            isQuarantined: false,
          },
          {
            id: "qa-fan-001",
            model: "fan",
            browsePath: ["qa", "qa-fan-001"],
            lifecycleStage: "running",
            operatingHours: 2,
            activeFaults: [],
            isQuarantined: false,
          },
        ],
        config: {
          seed: 42,
          tickIntervalMs: 1000,
          timeMultiplier: 1,
          adapters: adapters.map((adapter) =>
            typeof adapter === "object" &&
            adapter !== null &&
            "name" in adapter &&
            typeof adapter.name === "string"
              ? adapter.name
              : "unknown",
          ),
          template: {
            name: "test-template",
            path: "/tmp/test.miravo.yaml",
          },
        },
        availableAdapters: [],
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;
}

afterEach(async () => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
  delete Bun.env["MIRAVO_HOME"];
  delete Bun.env["MIRAVO_ADMIN_URL"];
  delete Bun.env["MIRAVO_ADMIN_HOST"];
  delete Bun.env["MIRAVO_ADMIN_PORT"];
  resetExitCode();
  if (testHome) {
    await rm(testHome, { recursive: true, force: true });
  }
});

describe("miravo status", () => {
  test("sets exit code 1 with invalid admin URL", async () => {
    const { program } = await findCliCommand("status");
    program.exitOverride();

    try {
      await program.parseAsync(["node", "miravo", "status", "--admin-url", "not-a-url"]);
    } catch {}

    expect(process.exitCode).toBe(1);
  });

  test("never probes 8080: no flag, env or pointer is an error with a fix hint", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-status-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;
    const requested: string[] = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      requested.push(String(input));
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;

    const stderrWrite = process.stderr.write;
    let stderr = "";
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as unknown as typeof process.stderr.write;
    try {
      await runCliCommand(["status", "--json"]);
    } finally {
      process.stderr.write = stderrWrite;
    }

    expect(requested).toEqual([]);
    expect(process.exitCode).toBe(2);
    const { error } = JSON.parse(stderr) as {
      error: { message: string; hint: string; exitCode: number };
    };
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(`No Miravo factory found for MIRAVO_HOME=${testHome}.`);
    expect(error.hint).toBe(
      "Start one with `miravo start`, or pass --admin-url / set MIRAVO_ADMIN_URL.",
    );
  });

  test("prints no-factory as plain info on stdout with exit 2 and no error prefix", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-status-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    let stdout = "";
    let stderr = "";
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as unknown as typeof process.stdout.write;
    const stderrWrite = process.stderr.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as unknown as typeof process.stderr.write;
    unlockLogger();
    configureLogger({ plain: true, quiet: false });
    lockLogger();
    try {
      await runCliCommand(["status"]);
    } finally {
      process.stderr.write = stderrWrite;
      unlockLogger();
      configureLogger({ quiet: true });
      lockLogger();
    }

    expect(process.exitCode).toBe(2);
    expect(stdout.trim()).toBe(
      `No Miravo factory found for MIRAVO_HOME=${testHome}. Start one with 'miravo start', or pass --admin-url / set MIRAVO_ADMIN_URL.`,
    );
    expect(stderr).toBe("");
  });

  test("an unreachable MIRAVO_ADMIN_URL is a transport error naming the URL", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-status-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;
    Bun.env["MIRAVO_ADMIN_URL"] = "http://127.0.0.1:50999";
    globalThis.fetch = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;

    const stderrWrite = process.stderr.write;
    let stderr = "";
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as unknown as typeof process.stderr.write;
    try {
      await runCliCommand(["status", "--json"]);
    } finally {
      process.stderr.write = stderrWrite;
      delete Bun.env["MIRAVO_ADMIN_URL"];
    }

    expect(process.exitCode).toBe(2);
    const { error } = JSON.parse(stderr) as { error: { message: string } };
    expect(error.message).toBe("cannot reach Miravo at http://127.0.0.1:50999");
  });

  test("--json lists templates[] and standalone[] next to metrics and state", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-status-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;
    await writeDetachedRuntime(makeRuntime());
    mockStatusApi();
    let stdout = "";
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as unknown as typeof process.stdout.write;

    await runCliCommand(["status", "--json"]);

    expect(process.exitCode).toBe(0);
    const payload = JSON.parse(stdout) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(["metrics", "standalone", "state", "templates"]);
    expect(payload["templates"]).toEqual([
      {
        templateId: "smart-factory",
        templateName: "Smart Factory",
        templatePath: "/tmp/smart-factory.miravo.yaml",
        assetIds: ["pump-001"],
        models: ["pump"],
        areas: [{ name: "utilities", lines: ["water", "air"] }],
        pipes: [],
        connections: [],
      },
    ]);
    expect(payload["standalone"]).toEqual([{ id: "qa-fan-001", model: "fan" }]);
  });

  test("text output lists the template row and the standalone asset", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-status-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;
    await writeDetachedRuntime(makeRuntime());
    mockStatusApi();
    let stdout = "";
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as unknown as typeof process.stdout.write;
    unlockLogger();
    configureLogger({ plain: true, quiet: false });
    lockLogger();
    try {
      await runCliCommand(["status"]);
    } finally {
      unlockLogger();
      configureLogger({ quiet: true });
      lockLogger();
    }

    expect(stdout).toContain("Templates:");
    expect(stdout).toMatch(/smart-factory\s+Smart Factory\s+1\s+utilities \(water, air\)/);
    expect(stdout).toContain("Standalone:");
    expect(stdout).toMatch(/qa-fan-001\s+fan/);
    expect(stdout).not.toMatch(/Standalone:[\s\S]*pump-001/);
  });

  test("renders per-adapter client counts in human output", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-status-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;
    await writeDetachedRuntime(makeRuntime());

    let stdout = "";
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as unknown as typeof process.stdout.write;

    const base = {
      connected: true,
      messagesPublished: 5,
      messagesAttempted: 5,
      messagesFiltered: 0,
      errorsCount: 0,
      lastPublishMs: 2,
    };
    mockStatusApi([
      { name: "mqtt", metrics: { ...base, clients: { active: 1, subscriptions: 4 } } },
      { name: "opcua", metrics: { ...base, clients: { active: 2, subscriptions: 3 } } },
      { name: "modbus", metrics: { ...base, clients: { active: 3, reads: 1204, writes: 0 } } },
    ]);

    unlockLogger();
    configureLogger({ plain: true, quiet: false });
    lockLogger();

    await runCliCommand(["status"]);

    expect(stdout).toMatch(/MQTT:\s+connected \| 1 client \| 5 published/);
    expect(stdout).toMatch(/OPC UA:\s+connected \| 2 sessions \| 5 updates/);
    expect(stdout).toMatch(/Modbus:\s+connected \| 3 clients, 1,204 reads \| 5 updates/);

    unlockLogger();
    configureLogger({ quiet: true });
    lockLogger();
  });
});
