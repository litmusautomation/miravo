import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { DetachedRuntimeRecord } from "./detached-runtime.ts";
import {
  assertNoLiveFactory,
  detachedRuntimeAdminUrl,
  displayHost,
  probeDetachedRuntimeIdentity,
  readDetachedRuntime,
  removeDetachedRuntime,
  removeDetachedRuntimeIfMatches,
  resolveDetachedCommandTarget,
  resolveFactoryTarget,
  writeDetachedRuntime,
} from "./detached-runtime.ts";
import { acquireDetachedRuntimeLock } from "./startup-lock.ts";

let testHome: string;
const serverHandles: Array<{ stop: () => void }> = [];

afterEach(async () => {
  for (const handle of serverHandles) {
    handle.stop();
  }
  serverHandles.length = 0;
  delete Bun.env["MIRAVO_HOME"];
  delete Bun.env["MIRAVO_ADMIN_URL"];
  delete Bun.env["MIRAVO_ADMIN_HOST"];
  delete Bun.env["MIRAVO_ADMIN_PORT"];
  if (testHome) {
    await rm(testHome, { recursive: true, force: true });
  }
});

async function setupTestHome(): Promise<void> {
  testHome = await mkdtemp(join(tmpdir(), "miravo-detached-runtime-test-"));
  Bun.env["MIRAVO_HOME"] = testHome;
}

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

describe("detached-runtime", () => {
  test("writes and reads the detached runtime pointer", async () => {
    await setupTestHome();
    const runtime = makeRuntime();

    await writeDetachedRuntime(runtime);

    expect(await readDetachedRuntime()).toEqual(runtime);
  });

  test("removes the detached runtime pointer", async () => {
    await setupTestHome();
    await writeDetachedRuntime(makeRuntime());

    await removeDetachedRuntime();

    expect(await readDetachedRuntime()).toBeNull();
  });

  test("removes the detached runtime pointer only when pid and processId match", async () => {
    await setupTestHome();
    const runtime = makeRuntime({ pid: 12_345, processId: "run-match" });
    await writeDetachedRuntime(runtime);

    expect(
      await removeDetachedRuntimeIfMatches({
        pid: 12_345,
        processId: "other-run",
      }),
    ).toBe(false);
    expect(await readDetachedRuntime()).toEqual(runtime);

    expect(
      await removeDetachedRuntimeIfMatches({
        pid: 12_345,
        processId: "run-match",
      }),
    ).toBe(true);
    expect(await readDetachedRuntime()).toBeNull();
  });

  test("matching detached runtime removal is a no-op when pointer is already gone", async () => {
    await setupTestHome();

    expect(
      await removeDetachedRuntimeIfMatches({
        pid: 12_345,
        processId: "run-missing",
      }),
    ).toBe(false);
    expect(await readDetachedRuntime()).toBeNull();
  });

  test("pointer removal waits for the startup lock and keeps a pointer renamed meanwhile", async () => {
    await setupTestHome();
    await writeDetachedRuntime(makeRuntime({ pid: 12_345, processId: "old-run" }));
    const lock = await acquireDetachedRuntimeLock();

    const removal = removeDetachedRuntimeIfMatches({ pid: 12_345, processId: "old-run" });
    const replacement = makeRuntime({ pid: 54_321, processId: "new-run" });
    await removeDetachedRuntime();
    await writeDetachedRuntime(replacement);
    await lock.release();

    expect(await removal).toBe(false);
    expect(await readDetachedRuntime()).toEqual(replacement);
  });

  test("stale pointer cleanup keeps a pointer replaced while the identity probe was in flight", async () => {
    await setupTestHome();
    let probeSeen!: () => void;
    const seen = new Promise<void>((resolve) => {
      probeSeen = resolve;
    });
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        probeSeen();
        await gate;
        return Response.json({ status: "ok", processId: "someone-else" });
      },
    });
    serverHandles.push(server);
    await writeDetachedRuntime(makeRuntime({ adminPort: server.port ?? 0, processId: "old-run" }));

    const resolving = resolveDetachedCommandTarget({});
    await seen;
    const replacement = makeRuntime({ pid: 54_321, processId: "new-run" });
    await removeDetachedRuntime();
    await writeDetachedRuntime(replacement);
    answer();

    expect((await resolving).kind).toBe("stale_pointer");
    expect(await readDetachedRuntime()).toEqual(replacement);
  });

  test("treats non-ready /api/readyz responses with a matching processId as verified", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json({ status: "paused", processId: "run-123" }, { status: 503 });
      },
    });
    serverHandles.push(server);
    const port = server.port;
    if (port === undefined) {
      throw new Error("Failed to allocate test port.");
    }

    const result = await probeDetachedRuntimeIdentity(
      makeRuntime({
        adminPort: port,
      }),
    );

    expect(result).toEqual({ status: "verified", ready: false });
  });

  test("uses explicit admin URL before pointer lookup", async () => {
    await setupTestHome();
    await writeDetachedRuntime(makeRuntime({ pid: 1_073_741_824 }));

    const target = await resolveDetachedCommandTarget({
      adminUrl: "http://127.0.0.1:9000",
    });

    expect(target).toEqual({
      kind: "configured",
      adminUrl: "http://127.0.0.1:9000",
      source: "explicit",
    });
    expect(await readDetachedRuntime()).not.toBeNull();
  });

  test("uses env admin URL before pointer lookup", async () => {
    await setupTestHome();
    await writeDetachedRuntime(makeRuntime({ pid: 1_073_741_824 }));
    Bun.env["MIRAVO_ADMIN_URL"] = "http://127.0.0.1:9001";

    const target = await resolveDetachedCommandTarget({});

    expect(target).toEqual({
      kind: "configured",
      adminUrl: "http://127.0.0.1:9001",
      source: "env",
    });
    expect(await readDetachedRuntime()).not.toBeNull();
  });

  test("falls back to the detached pointer when no admin URL is configured", async () => {
    await setupTestHome();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json({ status: "ok", processId: "run-123" }, { status: 200 });
      },
    });
    serverHandles.push(server);
    const port = server.port;
    if (port === undefined) {
      throw new Error("Failed to allocate test port.");
    }
    await writeDetachedRuntime(
      makeRuntime({
        adminPort: port,
      }),
    );

    const target = await resolveDetachedCommandTarget({});

    expect(target).toEqual({
      kind: "pointer",
      runtime: makeRuntime({
        adminPort: port,
      }),
      adminUrl: detachedRuntimeAdminUrl({
        adminHost: "127.0.0.1",
        adminPort: port,
      }),
      ready: true,
    });
  });

  test("cleans up a pointer that does not answer and whose process is gone", async () => {
    await setupTestHome();
    await writeDetachedRuntime(makeRuntime({ pid: 1_073_741_824, adminPort: 1 }));

    const target = await resolveDetachedCommandTarget({});

    expect(target).toEqual({
      kind: "stale_pointer",
      runtime: makeRuntime({ pid: 1_073_741_824, adminPort: 1 }),
      adminUrl: "http://127.0.0.1:1",
      previousStatus: "dead",
    });
    expect(await readDetachedRuntime()).toBeNull();
  });

  test("a pointer whose PID is absent locally stays live when /readyz answers with its processId", async () => {
    await setupTestHome();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({ status: "ok", processId: "run-123" }),
    });
    serverHandles.push(server);
    const runtime = makeRuntime({ pid: 1_073_741_824, adminPort: server.port ?? 0 });
    await writeDetachedRuntime(runtime);

    expect(await probeDetachedRuntimeIdentity(runtime)).toEqual({
      status: "verified",
      ready: true,
    });
    expect((await resolveDetachedCommandTarget({})).kind).toBe("pointer");
    expect(await readDetachedRuntime()).toEqual(runtime);
  });

  test("reports unreachable pointers without deleting them", async () => {
    await setupTestHome();
    await writeDetachedRuntime(
      makeRuntime({
        adminPort: 1,
      }),
    );

    const target = await resolveDetachedCommandTarget({});

    expect(target).toEqual({
      kind: "unreachable_pointer",
      runtime: makeRuntime({ adminPort: 1 }),
      adminUrl: "http://127.0.0.1:1",
    });
    expect(await readDetachedRuntime()).toEqual(makeRuntime({ adminPort: 1 }));
  });

  test("maps wildcard hosts to localhost for display", () => {
    expect(displayHost("0.0.0.0")).toBe("127.0.0.1");
    expect(displayHost("::")).toBe("127.0.0.1");
    expect(displayHost("192.168.1.50")).toBe("192.168.1.50");
  });
});

function serveReadyz(processId: string): number {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json({ status: "ok", processId }, { status: 200 });
    },
  });
  serverHandles.push(server);
  if (server.port === undefined) throw new Error("Failed to allocate test port.");
  return server.port;
}

describe("resolveFactoryTarget", () => {
  test("--admin-url beats MIRAVO_ADMIN_URL beats the pointer", async () => {
    await setupTestHome();
    await writeDetachedRuntime(makeRuntime({ adminPort: 8123 }));
    Bun.env["MIRAVO_ADMIN_URL"] = "http://127.0.0.1:9001";

    expect(await resolveFactoryTarget("http://127.0.0.1:9002")).toEqual({
      adminUrl: "http://127.0.0.1:9002",
      source: "explicit",
    });
    expect(await resolveFactoryTarget()).toEqual({
      adminUrl: "http://127.0.0.1:9001",
      source: "env",
    });
  });

  test("falls back to the verified pointer", async () => {
    await setupTestHome();
    const port = serveReadyz("run-123");
    await writeDetachedRuntime(makeRuntime({ adminPort: port }));

    const target = await resolveFactoryTarget();

    expect(target.source).toBe("pointer");
    expect(target.adminUrl).toBe(`http://127.0.0.1:${port}`);
  });

  test("no flag, env or pointer throws an actionable error and never defaults to 8080", async () => {
    await setupTestHome();
    Bun.env["MIRAVO_ADMIN_HOST"] = "10.0.0.9";
    Bun.env["MIRAVO_ADMIN_PORT"] = "9191";

    const error = await resolveFactoryTarget().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(`No Miravo factory found for MIRAVO_HOME=${testHome}.`);
  });
});

describe("assertNoLiveFactory", () => {
  test("refuses when a live factory owns the pointer", async () => {
    await setupTestHome();
    const port = serveReadyz("run-live");
    await writeDetachedRuntime(
      makeRuntime({ pid: process.ppid, adminPort: port, processId: "run-live" }),
    );

    const error = await assertNoLiveFactory().catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      `A Miravo factory is already running for MIRAVO_HOME=${testHome} (PID ${process.ppid} at http://127.0.0.1:${port}).`,
    );
    expect(await readDetachedRuntime()).not.toBeNull();
  });

  test("a same-host pointer holding this process's own pid is never proven stale by the pid match", async () => {
    await setupTestHome();
    const port = serveReadyz("run-123");
    serverHandles.pop()?.stop();
    const runtime = makeRuntime({ pid: process.pid, adminPort: port });
    await writeDetachedRuntime(runtime);

    const error = await assertNoLiveFactory().catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      `The factory (PID ${process.pid}) is unreachable at http://127.0.0.1:${port}.`,
    );
    expect(await readDetachedRuntime()).toEqual(runtime);
  });

  test("a same-pid pointer written by another host that cannot be reached is occupied, not stale", async () => {
    await setupTestHome();
    const port = serveReadyz("run-123");
    serverHandles.pop()?.stop();
    const foreign = makeRuntime({ pid: process.pid, adminPort: port, hostname: "other-container" });
    await writeDetachedRuntime(foreign);

    const error = await assertNoLiveFactory().catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      `Factory pointer ${testHome}/detached.json was written by host 'other-container' (PID ${process.pid}).`,
    );
    expect((error as { fix: string }).fix).toContain("MIRAVO_HOME must not be shared");
    expect((error as { fix: string }).fix).toContain(`delete '${testHome}/detached.json'`);
    expect(await readDetachedRuntime()).toEqual(foreign);
  });

  test("a pointer with this process's pid but a live factory answering is refused (shared PID 1)", async () => {
    await setupTestHome();
    const port = serveReadyz("run-123");
    await writeDetachedRuntime(makeRuntime({ pid: process.pid, adminPort: port }));

    const error = await assertNoLiveFactory().catch((e: unknown) => e);

    expect((error as Error).message).toContain("A Miravo factory is already running");
    expect(await readDetachedRuntime()).not.toBeNull();
  });

  test("a pointer whose processId does not match the answering server is stale", async () => {
    await setupTestHome();
    const port = serveReadyz("someone-else");
    await writeDetachedRuntime(makeRuntime({ pid: process.ppid, adminPort: port }));

    await assertNoLiveFactory();

    expect(await readDetachedRuntime()).toBeNull();
  });

  test("no pointer passes", async () => {
    await setupTestHome();
    await assertNoLiveFactory();
  });
});

describe("pointer liveness", () => {
  test("an unreachable foreign-host pointer is occupied even when its pid is not running here", async () => {
    await setupTestHome();
    const runtime = makeRuntime({ pid: 1_073_741_824, adminPort: 1, hostname: "other-host" });
    await writeDetachedRuntime(runtime);

    expect(await probeDetachedRuntimeIdentity(runtime)).toEqual({
      status: "unreachable",
      ready: false,
    });
    const error = await assertNoLiveFactory().catch((e: unknown) => e);
    expect((error as Error).message).toBe(
      `Factory pointer ${testHome}/detached.json was written by host 'other-host' (PID 1073741824).`,
    );
    expect(await readDetachedRuntime()).toEqual(runtime);
  });

  test("an unreachable pointer written by this host whose pid is gone is removed", async () => {
    await setupTestHome();
    const runtime = makeRuntime({ pid: 1_073_741_824, adminPort: 1 });
    await writeDetachedRuntime(runtime);

    expect(await probeDetachedRuntimeIdentity(runtime)).toEqual({ status: "dead", ready: false });
    await assertNoLiveFactory();
    expect(await readDetachedRuntime()).toBeNull();
  });

  test("a same-host pointer whose live PID stopped answering is never declared stale", async () => {
    await setupTestHome();
    const runtime = makeRuntime({ pid: process.ppid, adminPort: 1 });
    await writeDetachedRuntime(runtime);

    expect(await probeDetachedRuntimeIdentity(runtime)).toEqual({
      status: "unreachable",
      ready: false,
    });
    const error = await assertNoLiveFactory().catch((e: unknown) => e);
    expect((error as Error).message).toContain(`PID ${process.ppid}) is unreachable`);
    expect((error as { fix: string }).fix).toContain(`delete '${join(testHome, "detached.json")}'`);
    expect(await readDetachedRuntime()).toEqual(runtime);
  });

  test("a pointer in an unknown shape fails closed instead of reading as no factory", async () => {
    await setupTestHome();
    const { processId: _omitted, ...rest } = makeRuntime({ adminPort: 1 });
    const unknownShape = { ...rest, runId: "run-123" };
    const path = join(testHome, "detached.json");
    await Bun.write(path, JSON.stringify(unknownShape));

    const readError = await readDetachedRuntime().catch((e: unknown) => e);
    const startError = await assertNoLiveFactory().catch((e: unknown) => e);
    const targetError = await resolveDetachedCommandTarget({}).catch((e: unknown) => e);

    for (const error of [readError, startError, targetError]) {
      expect((error as Error).message).toContain(
        `Factory pointer ${path} exists but cannot be read`,
      );
      expect((error as { fix: string }).fix).toContain(`delete '${path}'`);
    }
    expect(await Bun.file(path).json()).toEqual(unknownShape);
  });

  test("a pointer that is not JSON fails closed", async () => {
    await setupTestHome();
    await Bun.write(join(testHome, "detached.json"), "{not json");

    const error = await assertNoLiveFactory().catch((e: unknown) => e);

    expect((error as Error).message).toContain("exists but cannot be read");
    expect(await Bun.file(join(testHome, "detached.json")).text()).toBe("{not json");
  });

  test("a foreign pointer whose URL answers with another processId is not deleted", async () => {
    await setupTestHome();
    const port = serveReadyz("someone-else");
    const runtime = makeRuntime({ adminPort: port, hostname: "other-host" });
    await writeDetachedRuntime(runtime);

    const error = await assertNoLiveFactory().catch((e: unknown) => e);

    expect((error as Error).message).toContain("was written by host 'other-host'");
    expect(await readDetachedRuntime()).toEqual(runtime);
  });

  test("a pointer without a hostname parses and fails closed like a foreign pointer", async () => {
    await setupTestHome();
    const { hostname: _omitted, ...legacy } = makeRuntime({ pid: process.pid, adminPort: 1 });
    await Bun.write(join(testHome, "detached.json"), JSON.stringify(legacy));

    expect(await readDetachedRuntime()).toEqual(legacy);
    expect(await probeDetachedRuntimeIdentity(legacy)).toEqual({
      status: "unreachable",
      ready: false,
    });
    const error = await assertNoLiveFactory().catch((e: unknown) => e);
    expect((error as Error).message).toContain("records no host");
    expect((error as { fix: string }).fix).toContain(join(testHome, "detached.json"));
    expect(await readDetachedRuntime()).toEqual(legacy);
  });

  test("the commit is exclusive: it throws when a pointer exists and leaves that pointer intact", async () => {
    await setupTestHome();
    const first = makeRuntime({ processId: "first" });
    await writeDetachedRuntime(first);

    const error = await writeDetachedRuntime(makeRuntime({ processId: "second" })).catch(
      (e: unknown) => e,
    );

    expect((error as Error).message).toBe(
      `Another factory committed its runtime pointer first for MIRAVO_HOME=${testHome}.`,
    );
    expect((error as { fix: string }).fix).toContain("miravo stop");
    expect(await readDetachedRuntime()).toEqual(first);
    expect((await readdir(testHome)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
