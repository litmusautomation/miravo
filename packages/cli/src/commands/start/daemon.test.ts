import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AvailableAdapter } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { readDetachedRuntime } from "../../lib/detached-runtime.ts";
import { acquireDetachedRuntimeLock } from "../../lib/startup-lock.ts";
import { configureLogger, lockLogger, unlockLogger } from "../../logger.ts";
import { muteAllLoggers, resetExitCode } from "../cli-test-setup.ts";
import { detachAction } from "./daemon.ts";
import { summarizeStartupFailure } from "./startup-failure.ts";

const DETACHED_TEST_PID = 42_424;
const DETACHED_TEST_PROCESS_ID = "11111111-1111-4111-8111-111111111111";

let testHome = "";
const originalFetch = globalThis.fetch;
const originalSpawn = Bun.spawn;
const originalExit = process.exit;
const originalKill = process.kill;
const originalRandomUUID = crypto.randomUUID;
const originalArgv = [...process.argv];

beforeEach(resetExitCode);

afterEach(async () => {
  globalThis.fetch = originalFetch;
  Bun.spawn = originalSpawn;
  process.exit = originalExit;
  process.kill = originalKill;
  crypto.randomUUID = originalRandomUUID;
  process.argv = [...originalArgv];
  delete Bun.env["MIRAVO_HOME"];
  resetExitCode();
  if (testHome) {
    await rm(testHome, { recursive: true, force: true });
    testHome = "";
  }
});

async function prepareDetachedTest(prefix: string, argv: string[]): Promise<void> {
  testHome = await mkdtemp(join(tmpdir(), prefix));
  Bun.env["MIRAVO_HOME"] = testHome;
  process.argv = argv;
  crypto.randomUUID = () => DETACHED_TEST_PROCESS_ID;
  process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
    if (pid === DETACHED_TEST_PID && (signal === 0 || signal === undefined)) {
      return true;
    }
    return originalKill(pid, signal);
  }) as typeof process.kill;
}

function mockDetachedSpawn(expectedCmd: readonly string[]): {
  readonly unrefCalled: () => boolean;
} {
  let called = false;
  Bun.spawn = ((options: {
    readonly cmd: readonly string[];
    readonly detached?: boolean;
    readonly env?: Record<string, string | undefined>;
  }) => {
    expect(options.cmd).toEqual(expectedCmd);
    expect(options.detached).toBe(true);
    return {
      pid: DETACHED_TEST_PID,
      unref() {
        called = true;
      },
      kill() {},
    } as ReturnType<typeof Bun.spawn>;
  }) as unknown as typeof Bun.spawn;

  return { unrefCalled: () => called };
}

function mockReadyzProbe(
  availableAdapters: readonly AvailableAdapter[] | null = [],
  consoleStatus = { url: null as string | null, warning: null as string | null },
): void {
  writeFileSync(
    join(testHome, `startup-${DETACHED_TEST_PROCESS_ID}.json`),
    JSON.stringify({
      schemaVersion: 1,
      status: "ready",
      processId: DETACHED_TEST_PROCESS_ID,
      pid: DETACHED_TEST_PID,
      adminUrl: "http://127.0.0.1:8080",
      seed: 42,
      speed: 1,
      templateIds: [],
      console: consoleStatus,
      protocols: Object.fromEntries(
        (availableAdapters ?? [])
          .filter((a) => a.enabled && a.endpoint)
          .map((a) => [a.name, a.endpoint]),
      ),
    }),
  );
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
      return Response.json({ status: "ok", processId: DETACHED_TEST_PROCESS_ID }, { status: 200 });
    }
    if (url.endsWith(`${ADMIN_API_PREFIX}/state`)) {
      if (availableAdapters === null) return new Response(null, { status: 503 });
      return Response.json({
        models: [],
        assets: [],
        config: { seed: 42, tickIntervalMs: 1000, timeMultiplier: 1, adapters: [] },
        availableAdapters,
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;
}

function createDetachOptions(): Parameters<typeof detachAction>[0] {
  return {
    factoryName: "test-sim",
    templatePath: "/tmp/test-template.miravo.yaml",
    seed: 42,
    seedExplicit: false,
    adminHost: "127.0.0.1",
    adminPort: 8080,
    mqttPort: 1883,
    mqttHost: "0.0.0.0",
    mqttEmbedded: true,
    mqttEnabled: true,
    opcuaPort: undefined,
    opcuaHost: undefined,
    opcuaEnabled: false,
    modbusPort: undefined,
    modbusHost: undefined,
    modbusEnabled: false,
  };
}

describe("detachAction", () => {
  test("a startup whose lock was reclaimed while the child booted writes no pointer and kills the child", async () => {
    await prepareDetachedTest("miravo-detach-lost-lock-", ["bun", "miravo", "start", "-d"]);
    const killed: Array<number | NodeJS.Signals | undefined> = [];
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid === DETACHED_TEST_PID && (signal === 0 || signal === undefined)) return true;
      return originalKill(pid, signal);
    }) as typeof process.kill;
    Bun.spawn = (() =>
      ({
        pid: DETACHED_TEST_PID,
        unref() {},
        kill(signal?: NodeJS.Signals) {
          killed.push(signal);
        },
      }) as ReturnType<typeof Bun.spawn>) as unknown as typeof Bun.spawn;
    const foreignLock = JSON.stringify({
      token: "other-starter",
      pid: 4242,
      hostname: "other-host",
      createdAt: "2026-10-10T10:00:00Z",
    });
    mockReadyzProbe();
    globalThis.fetch = (async () => {
      await Bun.write(join(testHome, "detached.lock.2"), foreignLock);
      return Response.json({ status: "ok", processId: DETACHED_TEST_PROCESS_ID }, { status: 200 });
    }) as unknown as typeof fetch;

    const error = await detachAction(createDetachOptions()).catch((e: unknown) => e);

    expect((error as Error).message).toContain("startup lock was lost");
    expect(await readDetachedRuntime()).toBeNull();
    expect(killed).toEqual(["SIGKILL"]);
    expect(await Bun.file(join(testHome, "detached.lock.2")).text()).toBe(foreignLock);
  });

  test("successful detached start releases the startup lock without calling process.exit", async () => {
    await prepareDetachedTest("miravo-detach-test-", [
      "bun",
      "miravo",
      "start",
      "-d",
      "--template",
      "test-template",
    ]);

    let exitCalled = false;
    process.exit = ((_code?: number) => {
      exitCalled = true;
      throw new Error("process.exit should not be called");
    }) as typeof process.exit;

    const spawn = mockDetachedSpawn([
      process.execPath,
      "miravo",
      "start",
      "--template",
      "test-template",
      "--name",
      "test-sim",
      "--seed",
      "42",
    ]);
    mockReadyzProbe();

    await detachAction(createDetachOptions());

    expect(exitCalled).toBe(false);
    expect(spawn.unrefCalled()).toBe(true);
    await (await acquireDetachedRuntimeLock()).release();

    const runtime = await readDetachedRuntime();
    expect(runtime).not.toBeNull();
    expect(runtime?.pid).toBe(DETACHED_TEST_PID);
    expect(runtime?.adminPort).toBe(8080);
    expect(runtime?.adminHost).toBe("127.0.0.1");
    expect(runtime?.name).toBe("test-sim");
    expect(runtime?.templatePath).toBe("/tmp/test-template.miravo.yaml");
    expect(runtime?.processId).toBe(DETACHED_TEST_PROCESS_ID);
  });

  test.each(["processId", "pid"] as const)(
    "ignores a stale handshake with the wrong %s and removes only its own artifact",
    async (field) => {
      await prepareDetachedTest("miravo-detach-stale-handshake-", ["bun", "miravo", "start", "-d"]);
      mockDetachedSpawn([
        process.execPath,
        "miravo",
        "start",
        "--name",
        "test-sim",
        "--seed",
        "42",
      ]);
      mockReadyzProbe();
      const path = join(testHome, `startup-${DETACHED_TEST_PROCESS_ID}.json`);
      const valid = await Bun.file(path).text();
      const stale = JSON.parse(valid) as Record<string, unknown>;
      stale[field] = field === "pid" ? DETACHED_TEST_PID + 1 : "another-process";
      await Bun.write(path, JSON.stringify(stale));
      const unrelated = join(testHome, "startup-another-process.json");
      await Bun.write(unrelated, "other factory handshake");
      let pointerBeforeValid = false;
      const publication = (async () => {
        await Bun.sleep(150);
        pointerBeforeValid = await Bun.file(join(testHome, "detached.json")).exists();
        await Bun.write(path, valid);
      })();
      await detachAction(createDetachOptions());
      await publication;
      expect(pointerBeforeValid).toBe(false);
      expect(await Bun.file(path).exists()).toBe(false);
      expect(await Bun.file(unrelated).text()).toBe("other factory handshake");
      expect((await readDetachedRuntime())?.processId).toBe(DETACHED_TEST_PROCESS_ID);
    },
  );

  test.each([
    { httpStatus: 503, status: "fail" },
    { httpStatus: 200, status: "fail" },
    { httpStatus: 503, status: "ok" },
  ])(
    "waits for healthy readiness after matching-identity HTTP $httpStatus/status $status",
    async ({ httpStatus, status }) => {
      await prepareDetachedTest("miravo-detach-unhealthy-", ["bun", "miravo", "start", "-d"]);
      mockDetachedSpawn([
        process.execPath,
        "miravo",
        "start",
        "--name",
        "test-sim",
        "--seed",
        "42",
      ]);
      mockReadyzProbe();
      let recovered = false;
      let succeeded = false;
      let receivedProbe = (): void => {};
      const probed = new Promise<void>((resolve) => {
        receivedProbe = resolve;
      });
      globalThis.fetch = (async (input) => {
        if (!String(input).endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
          throw new Error(`Unexpected fetch: ${String(input)}`);
        }
        receivedProbe();
        return Response.json(
          { processId: DETACHED_TEST_PROCESS_ID, status: recovered ? "ok" : status },
          { status: recovered ? 200 : httpStatus },
        );
      }) as typeof fetch;
      const startup = detachAction(createDetachOptions()).then(() => {
        succeeded = true;
      });
      await probed;
      await Bun.sleep(150);
      const prematureSuccess = succeeded;
      const prematurePointer = await readDetachedRuntime();
      recovered = true;
      await startup;
      expect(prematureSuccess).toBe(false);
      expect(prematurePointer).toBeNull();
      expect((await readDetachedRuntime())?.processId).toBe(DETACHED_TEST_PROCESS_ID);
      expect(
        await Bun.file(join(testHome, `startup-${DETACHED_TEST_PROCESS_ID}.json`)).exists(),
      ).toBe(false);
    },
  );

  test("compiled standalone detach strips Bun virtual entrypoint from child argv", async () => {
    await prepareDetachedTest("miravo-detach-compiled-test-", [
      "bun",
      "/$bunfs/root/index",
      "start",
      "-d",
      "--template",
      "test-template",
    ]);
    const spawn = mockDetachedSpawn([
      process.execPath,
      "start",
      "--template",
      "test-template",
      "--name",
      "test-sim",
      "--seed",
      "42",
    ]);
    mockReadyzProbe();

    await detachAction(createDetachOptions());

    expect(spawn.unrefCalled()).toBe(true);
    await (await acquireDetachedRuntimeLock()).release();
  });

  test.each([
    {
      label: "prints the console url when it is served",
      console: { url: "http://127.0.0.1:8080/", warning: null },
      expected: ["  Console   http://127.0.0.1:8080/"],
      absent: "Console unavailable",
      availableAdapters: [],
    },
    {
      label: "prints the fix when the console build is missing",
      console: { url: null, warning: "Console unavailable: reinstall or pass --no-ui." },
      expected: ["Console unavailable: reinstall or pass --no-ui."],
      absent: "  Console   ",
      availableAdapters: [],
    },
    {
      label: "prints the restored child's S7 endpoint without a parent boot option",
      console: { url: null, warning: null },
      availableAdapters: [
        { name: "s7", config: {}, enabled: true, pending: false, endpoint: "s7://127.0.0.1:11102" },
      ],
      expected: ["  S7        s7://127.0.0.1:11102"],
      absent: "s7://127.0.0.1:1102",
    },
    {
      label: "omits S7 when the child reports it disabled",
      console: { url: null, warning: null },
      availableAdapters: [{ name: "s7", config: {}, enabled: false, pending: false }],
      expected: ["Factory started in the background."],
      absent: "  S7        ",
    },
    {
      label: "uses the handshake without requiring authenticated admin introspection",
      console: { url: null, warning: null },
      availableAdapters: null,
      expected: ["Factory started in the background."],
      absent: "  S7        ",
    },
  ])(
    "detach summary $label",
    async ({ console: consoleStatus, availableAdapters, expected, absent }) => {
      await prepareDetachedTest("miravo-detach-console-", [
        "bun",
        "miravo",
        "start",
        "-d",
        "--template",
        "test-template",
      ]);
      mockDetachedSpawn([
        process.execPath,
        "miravo",
        "start",
        "--template",
        "test-template",
        "--name",
        "test-sim",
        "--seed",
        "42",
      ]);
      mockReadyzProbe(availableAdapters, consoleStatus);
      const originalWrite = process.stdout.write.bind(process.stdout);
      const originalStatusWrite = process.stderr.write.bind(process.stderr);
      let statusOutput = "";
      process.stderr.write = ((chunk: unknown) => {
        statusOutput += String(chunk);
        return true;
      }) as typeof process.stderr.write;
      let output = "";
      process.stdout.write = ((chunk: unknown) => {
        output += String(chunk);
        return true;
      }) as typeof process.stdout.write;
      unlockLogger();
      configureLogger({ plain: true });
      lockLogger();
      try {
        await detachAction({ ...createDetachOptions(), console: consoleStatus });
      } finally {
        process.stdout.write = originalWrite;
        process.stderr.write = originalStatusWrite;
        muteAllLoggers();
      }
      await (await acquireDetachedRuntimeLock()).release();

      expect((await readDetachedRuntime())?.pid).toBe(DETACHED_TEST_PID);
      expect(statusOutput).toContain('Starting factory "test-sim" in the background');
      for (const line of expected) expect(output).toContain(line);
      expect(output).not.toContain(absent);
    },
  );

  test("a live child without a matching handshake times out, kills only that child and cleans only its artifact", async () => {
    await prepareDetachedTest("miravo-detach-timeout-", ["bun", "miravo", "start", "-d"]);
    const killedByHandle: Array<NodeJS.Signals | undefined> = [];
    Bun.spawn = ((options: { readonly cmd: readonly string[] }) => {
      expect(options.cmd).toEqual([
        process.execPath,
        "miravo",
        "start",
        "--name",
        "test-sim",
        "--seed",
        "42",
      ]);
      return {
        pid: DETACHED_TEST_PID,
        unref() {},
        kill(signal?: NodeJS.Signals) {
          killedByHandle.push(signal);
        },
      } as ReturnType<typeof Bun.spawn>;
    }) as unknown as typeof Bun.spawn;
    mockReadyzProbe();
    const ownPath = join(testHome, `startup-${DETACHED_TEST_PROCESS_ID}.json`);
    await Bun.write(ownPath, JSON.stringify({ status: "not-ready" }));
    const ownDraft = `${ownPath}.${DETACHED_TEST_PID}.tmp`;
    await Bun.write(ownDraft, "draft");
    const unrelatedDraft = `${ownPath}.999.tmp`;
    await Bun.write(unrelatedDraft, "other");
    const unrelated = join(testHome, "startup-other.json");
    await Bun.write(unrelated, "another factory");
    const started = performance.now();
    const error = await detachAction(createDetachOptions()).catch((cause: unknown) => cause);
    expect((error as Error).message).toContain("within the readiness timeout");
    expect(performance.now() - started).toBeLessThan(33_000);
    expect(killedByHandle).toEqual(["SIGKILL"]);
    expect(await readDetachedRuntime()).toBeNull();
    expect(await Bun.file(ownPath).exists()).toBe(false);
    expect(await Bun.file(ownDraft).exists()).toBe(false);
    expect(await Bun.file(unrelatedDraft).text()).toBe("other");
    expect(await Bun.file(unrelated).text()).toBe("another factory");
  }, 35_000);

  test("child that dies during startup surfaces cause, fix, and log path and fails fast", async () => {
    await prepareDetachedTest("miravo-detach-dead-", ["bun", "miravo", "start", "-d"]);
    const aliveKill = process.kill;
    let dead = false;
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid === DETACHED_TEST_PID && signal === 0 && dead) {
        throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      }
      return aliveKill(pid, signal);
    }) as typeof process.kill;
    Bun.spawn = (() => {
      writeFileSync(
        join(testHome, "detached.log"),
        "booting\nerror: OPC UA port 4840 is already in use.\n",
      );
      dead = true;
      return {
        pid: DETACHED_TEST_PID,
        unref() {},
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>;
    }) as unknown as typeof Bun.spawn;
    globalThis.fetch = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;

    const startedAt = Date.now();
    const error = await detachAction(createDetachOptions()).then(
      () => null,
      (err: unknown) => err as { message: string; fix?: string },
    );

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(error?.message).toBe(
      'Factory "test-sim" exited during startup: OPC UA port 4840 is already in use.',
    );
    expect(error?.fix).toBe(
      [
        "Port 4840 (OPC UA, --opcua-port) is in use. Pick another port or stop the process using it.",
        "booting",
        `Log file: ${join(testHome, "detached.log")}`,
      ].join("\n"),
    );
    expect(await readDetachedRuntime()).toBeNull();
  });

  test("child log with repeated adapter errors yields one cause and no glued Fix text", async () => {
    await prepareDetachedTest("miravo-detach-dup-", ["bun", "miravo", "start", "-d"]);
    const aliveKill = process.kill;
    let dead = false;
    process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
      if (pid === DETACHED_TEST_PID && signal === 0 && dead) {
        throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      }
      return aliveKill(pid, signal);
    }) as typeof process.kill;
    const mqttError =
      'Protocol adapter "mqtt": Embedded MQTT broker failed to start because port 29883 is already in use.';
    Bun.spawn = (() => {
      writeFileSync(
        join(testHome, "detached.log"),
        [
          "start Engine: Starting Miravo...",
          `error Engine: ${mqttError} {"context":"mqtt:start"} ${mqttError}`,
          `error Config: Failed to enable adapter "mqtt": ${mqttError}`,
          "error Config: Fix: The port is already in use. Choose a different port or stop the process using it.",
          "",
        ].join("\n"),
      );
      dead = true;
      return {
        pid: DETACHED_TEST_PID,
        unref() {},
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>;
    }) as unknown as typeof Bun.spawn;
    globalThis.fetch = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;

    const error = await detachAction(createDetachOptions()).then(
      () => null,
      (err: unknown) => err as { message: string; fix?: string },
    );

    expect(error?.message).toBe(`Factory "test-sim" exited during startup: ${mqttError}`);
    expect(error?.fix).toBe(
      [
        "Port 29883 (MQTT, -p/--mqtt-port) is in use. Pick another port or stop the process using it.",
        "Starting Miravo...",
        `Log file: ${join(testHome, "detached.log")}`,
      ].join("\n"),
    );
  });
});

describe("summarizeStartupFailure", () => {
  test("reads the cause and fix from a child log written in the error/fix format", () => {
    const failure = summarizeStartupFailure(
      [
        "start Engine: Starting Miravo...",
        'error: Invalid template "bad.miravo.yaml" (1 error)',
        "fix: Check the YAML syntax.",
        "",
      ].join("\n"),
    );

    expect(failure.cause).toBe('Invalid template "bad.miravo.yaml" (1 error)');
    expect(failure.fix).toBe("Check the YAML syntax.");
    expect(failure.tail).toBe("Starting Miravo...");
  });

  test("keeps the fix of the reported cause when another adapter's error is thrown last", () => {
    const failure = summarizeStartupFailure(
      [
        "start Engine: Starting Miravo...",
        'error Engine: Protocol adapter "opcua": OPC UA standard nodeset not found at /x/nodesets/Opc.Ua.NodeSet2.xml. {"context":"opcua:start","fix":"Reinstall Miravo."}',
        'error Engine: Protocol adapter "mqtt": Embedded MQTT broker failed to start because port 41883 is already in use. {"context":"mqtt:start","fix":"Choose a different port."}',
        'error: failed to enable adapter "mqtt": Protocol adapter "mqtt": Embedded MQTT broker failed to start because port 41883 is already in use',
        "fix: the port is already in use. Choose a different port or stop the process using it",
        "",
      ].join("\n"),
    );

    expect(failure.cause).toBe(
      'Protocol adapter "opcua": OPC UA standard nodeset not found at /x/nodesets/Opc.Ua.NodeSet2.xml.',
    );
    expect(failure.fix).toBe("Reinstall Miravo.");
    expect(failure.also).toBe("MQTT port 41883 in use");
  });
});
