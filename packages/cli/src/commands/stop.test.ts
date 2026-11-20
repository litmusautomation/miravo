import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetAdminClientStateForTest } from "../lib/admin-client.ts";
import type { DetachedRuntimeRecord } from "../lib/detached-runtime.ts";
import { readDetachedRuntime, writeDetachedRuntime } from "../lib/detached-runtime.ts";
import { resetExitCode, runCliCommand } from "./cli-test-setup.ts";

let testHome: string;
const originalFetch = globalThis.fetch;
const originalKill = process.kill;
const forwardKill = originalKill as (pid: number, signal?: number | NodeJS.Signals) => void;
const STOP_TEST_BASIC_AUTH = "Basic YWRtaW46dGVzdC1wYXNzd29yZA==";

function makeRuntime(overrides: Partial<DetachedRuntimeRecord> = {}): DetachedRuntimeRecord {
  return {
    pid: 42_424,
    adminPort: 8080,
    adminHost: "127.0.0.1",
    templatePath: "/tmp/test.miravo.yaml",
    startedAt: "2026-03-18T10:00:00Z",
    name: "test-sim",
    processId: "run-123",
    hostname: hostname(),
    ...overrides,
  };
}

beforeEach(() => {
  resetExitCode();
  Bun.env["MIRAVO_ADMIN_PASSWORD"] = "test-password";
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  process.kill = originalKill;
  resetAdminClientStateForTest();
  delete Bun.env["MIRAVO_HOME"];
  delete Bun.env["MIRAVO_ADMIN_PASSWORD"];
  resetExitCode();
  if (testHome) {
    await rm(testHome, { recursive: true, force: true });
  }
});

describe("miravo stop", () => {
  test("force-kills a verified detached runtime after /api/shutdown makes /api/readyz disappear", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-stop-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    let alive = true;
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid !== 42_424) {
        return forwardKill(pid, signal);
      }
      if (signal === 0 || signal === undefined) {
        if (!alive) {
          const error = new Error("ESRCH") as NodeJS.ErrnoException;
          error.code = "ESRCH";
          throw error;
        }
        return;
      }
      if (signal === "SIGKILL") {
        alive = false;
      }
    }) as typeof process.kill;

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
        return Response.json({ status: "paused", processId: "run-123" }, { status: 503 });
      }
      if (url.endsWith(`${ADMIN_API_PREFIX}/shutdown`)) {
        expect(init?.method).toBe("POST");
        expect((init?.headers as Record<string, string> | undefined)?.["authorization"]).toBe(
          STOP_TEST_BASIC_AUTH,
        );
        return Response.json({ status: "shutting_down" }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await writeDetachedRuntime(makeRuntime());

    await runCliCommand(["stop", "--timeout", "0.001"]);

    expect(alive).toBe(false);
    expect(await readDetachedRuntime()).toBeNull();
    expect(process.exitCode).toBe(0);
  });

  test("reports and removes a stale detached pointer", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-stop-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    await writeDetachedRuntime(
      makeRuntime({
        pid: 1_073_741_824,
      }),
    );
    const old = new Date(Date.now() - 60_000);
    await utimes(join(testHome, "detached.json"), old, old);

    await runCliCommand(["stop"]);

    expect(await readDetachedRuntime()).toBeNull();
    expect(process.exitCode).toBe(0);
  });

  test("removes the detached pointer when stopping the managed process via --admin-url", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-stop-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    let alive = true;
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid !== 42_424) {
        return forwardKill(pid, signal);
      }
      if (signal === 0 || signal === undefined) {
        if (!alive) {
          const error = new Error("ESRCH") as NodeJS.ErrnoException;
          error.code = "ESRCH";
          throw error;
        }
        return;
      }
    }) as typeof process.kill;

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
        return Response.json({ status: "ok", processId: "run-123" }, { status: 200 });
      }
      if (url.endsWith(`${ADMIN_API_PREFIX}/shutdown`)) {
        expect(init?.method).toBe("POST");
        expect((init?.headers as Record<string, string> | undefined)?.["authorization"]).toBe(
          STOP_TEST_BASIC_AUTH,
        );
        alive = false;
        return Response.json({ status: "shutting_down" }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await writeDetachedRuntime(makeRuntime());

    await runCliCommand(["stop", "--admin-url", "http://127.0.0.1:8080"]);

    expect(await readDetachedRuntime()).toBeNull();
    expect(process.exitCode).toBe(0);
  });

  test("keeps the detached pointer when managed --admin-url shutdown never proves pid exit", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-stop-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid !== 42_424) {
        return forwardKill(pid, signal);
      }
      if (signal === 0 || signal === undefined) {
        return;
      }
    }) as typeof process.kill;

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
        return Response.json({ status: "ok", processId: "run-123" }, { status: 200 });
      }
      if (url.endsWith(`${ADMIN_API_PREFIX}/shutdown`)) {
        expect(init?.method).toBe("POST");
        expect((init?.headers as Record<string, string> | undefined)?.["authorization"]).toBe(
          STOP_TEST_BASIC_AUTH,
        );
        return Response.json({ status: "shutting_down" }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await writeDetachedRuntime(makeRuntime());

    await runCliCommand(["stop", "--admin-url", "http://127.0.0.1:8080", "--timeout", "0.2"]);

    expect(await readDetachedRuntime()).toEqual(makeRuntime());
    expect(process.exitCode).toBe(2);
  });

  test("falls back to verified pid stop when managed --admin-url shutdown request fails", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-stop-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    let alive = true;
    const signals: string[] = [];
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid !== 42_424) {
        return forwardKill(pid, signal);
      }
      if (signal === 0 || signal === undefined) {
        if (!alive) {
          const error = new Error("ESRCH") as NodeJS.ErrnoException;
          error.code = "ESRCH";
          throw error;
        }
        return;
      }
      if (typeof signal === "string") {
        signals.push(signal);
      }
      if (signal === "SIGTERM") {
        alive = false;
      }
    }) as typeof process.kill;

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
        return Response.json({ status: "ok", processId: "run-123" }, { status: 200 });
      }
      if (url.endsWith(`${ADMIN_API_PREFIX}/shutdown`)) {
        expect(init?.method).toBe("POST");
        expect((init?.headers as Record<string, string> | undefined)?.["authorization"]).toBe(
          STOP_TEST_BASIC_AUTH,
        );
        throw new Error("socket hang up");
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await writeDetachedRuntime(makeRuntime());

    await runCliCommand(["stop", "--admin-url", "http://127.0.0.1:8080"]);

    expect(signals).toEqual(["SIGTERM"]);
    expect(alive).toBe(false);
    expect(await readDetachedRuntime()).toBeNull();
    expect(process.exitCode).toBe(0);
  });

  test("never removes a newer factory's pointer that replaced the one being stopped", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-stop-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    let alive = true;
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid !== 42_424) return forwardKill(pid, signal);
      if ((signal === 0 || signal === undefined) && !alive) {
        const error = new Error("ESRCH") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      }
    }) as typeof process.kill;

    const successor = makeRuntime({ pid: 51_515, processId: "run-456", adminPort: 8081 });
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
        return Response.json({ status: "ok", processId: "run-123" }, { status: 200 });
      }
      if (url.endsWith(`${ADMIN_API_PREFIX}/shutdown`)) {
        alive = false;
        await rm(join(testHome, "detached.json"));
        await writeDetachedRuntime(successor);
        return Response.json({ status: "shutting_down" }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await writeDetachedRuntime(makeRuntime());

    await runCliCommand(["stop"]);

    expect(await readDetachedRuntime()).toEqual(successor);
    expect(process.exitCode).toBe(0);
  });

  test("stops a verified foreign-host factory over HTTP only: no signals, no PID wait, pointer left to its owner", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-stop-test-"));
    Bun.env["MIRAVO_HOME"] = testHome;

    const pidProbes: Array<number | NodeJS.Signals | undefined> = [];
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid !== 42_424) return forwardKill(pid, signal);
      pidProbes.push(signal);
    }) as typeof process.kill;

    let down = false;
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/shutdown`)) {
        down = true;
        return Response.json({ status: "shutting_down" }, { status: 200 });
      }
      if (down) throw new Error("ECONNREFUSED");
      if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
        return Response.json({ status: "ok", processId: "run-123" }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const foreign = makeRuntime({ hostname: "other-host" });
    await writeDetachedRuntime(foreign);

    await runCliCommand(["stop"]);

    expect(pidProbes).toEqual([]);
    expect(await readDetachedRuntime()).toEqual(foreign);
    expect(process.exitCode).toBe(0);
  });
});
