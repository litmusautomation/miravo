/**
 * E2E test: concurrent OPC UA client connections, reads, clean + unclean disconnect,
 * and reconnect. Validates the session-pool hardening changes (MAX_SESSIONS, HELLO_TIMEOUT).
 */
import { describe, expect, test } from "bun:test";
import type { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import "@miravo/opcua/hostname-compat";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import type { OPCUAClient as Client, ClientSession } from "node-opcua-client";
import { stringify as stringifyYAML } from "yaml";

const {
  AttributeIds,
  ClientSubscription,
  MessageSecurityMode,
  OPCUAClient,
  SecurityPolicy,
  TimestampsToReturn,
} = await import("node-opcua-client");

async function canBindLocalTcp(): Promise<boolean> {
  const probe = createServer();
  return new Promise((res) => {
    const cleanup = () => {
      try {
        probe.close();
      } catch {}
    };
    (probe as unknown as EventEmitter).once("error", () => {
      cleanup();
      res(false);
    });
    (probe as unknown as EventEmitter).once("listening", () => {
      cleanup();
      res(true);
    });
    probe.listen(0, "127.0.0.1");
  });
}

const TCP_AVAILABLE = await canBindLocalTcp();
const describeIfTcp = TCP_AVAILABLE ? describe : describe.skip;

interface RuntimeHandle {
  readonly process: Bun.Subprocess<"ignore", "pipe", "pipe">;
  readonly tmpDir: string;
  readonly opcuaPort: number;
  readonly adminUrl: string;
  readonly instancePath: string;
}

async function startRuntime(): Promise<RuntimeHandle> {
  const tmpDir = await mkdtemp(join(tmpdir(), "miravo-opcua-e2e-"));
  const templatePath = join(tmpDir, "e2e.miravo.yaml");
  const modelPath = join(tmpDir, "e2e-pump.asset.yaml");
  const readyFile = join(tmpDir, "ready.json");

  await Bun.write(
    modelPath,
    stringifyYAML({
      schema_version: "2",
      model: {
        name: "e2e-pump",
        namespace: "com.miravo.testing.e2e-pump",
        description: "Minimal pump for OPC UA concurrent-client e2e test.",
      },
      parameters: {},
      methods: {},
      members: {
        speed: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "rpm",
          generator: { type: "sine", center: 500, amplitude: 100, period: 10 },
        },
        status: {
          kind: "property",
          data_type: "String",
          access: "read",
          default: "running",
        },
      },
      faults: [],
    }),
  );

  await Bun.write(
    templatePath,
    stringifyYAML({
      kind: "MiravoTemplate",
      version: "1",
      name: "E2E Template",
      namespace: { prefix: "e2e" },
      areas: [
        {
          name: "plant",
          lines: [{ name: "line1", assets: [{ model: "e2e-pump", count: 1, variation: 0 }] }],
        },
      ],
      settings: { seed: 1, tick_interval_ms: 100, time_multiplier: 1 },
    }),
  );

  const proc = Bun.spawn({
    cmd: [
      "bun",
      "run",
      resolve(import.meta.dir, "executable-methods-runner.ts"),
      "--template",
      templatePath,
      "--ready-file",
      readyFile,
    ],
    cwd: resolve("."),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  try {
    const ready = await Promise.race([
      (async () => {
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          if (!(await Bun.file(readyFile).exists())) {
            await Bun.sleep(50);
            continue;
          }
          return (await Bun.file(readyFile).json()) as {
            readonly opcuaEndpointUrl: string;
            readonly adminUrl: string;
            readonly instancePath: string;
          };
        }
        throw new Error("Runtime did not write ready file within 20 s");
      })(),
      proc.exited.then((code) => {
        throw new Error(`Runtime exited early with code ${code}`);
      }),
    ]);

    const match = ready.opcuaEndpointUrl.match(/:(\d+)\/?$/);
    const opcuaPort = match?.[1] ? Number.parseInt(match[1], 10) : 0;
    return {
      process: proc,
      tmpDir,
      opcuaPort,
      adminUrl: ready.adminUrl,
      instancePath: ready.instancePath,
    };
  } catch (error) {
    proc.kill("SIGTERM");
    await proc.exited;
    const stdout = proc.stdout ? await new Response(proc.stdout).text() : "";
    const stderr = proc.stderr ? await new Response(proc.stderr).text() : "";
    await rm(tmpDir, { recursive: true, force: true });
    throw new Error(
      [
        `Failed to start runtime: ${error instanceof Error ? error.message : String(error)}`,
        stdout.trim() ? `stdout:\n${stdout.trim()}` : "",
        stderr.trim() ? `stderr:\n${stderr.trim()}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
  }
}

async function stopRuntime(handle: RuntimeHandle): Promise<void> {
  handle.process.kill("SIGTERM");
  await Promise.race([
    handle.process.exited,
    Bun.sleep(8_000).then(() => handle.process.kill("SIGKILL")),
  ]);
  await rm(handle.tmpDir, { recursive: true, force: true });
}

function makeClient(): Client {
  return OPCUAClient.create({
    securityMode: MessageSecurityMode.None,
    securityPolicy: SecurityPolicy.None,
    endpointMustExist: false,
    connectionStrategy: { maxRetry: 0, initialDelay: 0 },
  });
}

/**
 * Creates a client that will NOT send CloseSession on disconnect.
 * `keepPendingSessionsOnDisconnect: true` skips `_close_pending_sessions()`,
 * so the server retains the session slot until its 30 s watchdog fires.
 * Use this to simulate unclean client crashes.
 */
function makeZombieClient(): Client {
  return OPCUAClient.create({
    securityMode: MessageSecurityMode.None,
    securityPolicy: SecurityPolicy.None,
    endpointMustExist: false,
    connectionStrategy: { maxRetry: 0, initialDelay: 0 },
    keepPendingSessionsOnDisconnect: true,
  });
}

async function connectClient(port: number): Promise<{ client: Client; session: ClientSession }> {
  const client = makeClient();
  await client.connect(`opc.tcp://127.0.0.1:${port}`);
  const session = await client.createSession();
  return { client, session };
}

async function closeClient(client: Client, session: ClientSession): Promise<void> {
  await session.close().catch(() => {});
  await client.disconnect().catch(() => {});
}

async function readSpeed(session: ClientSession, assetPath: string): Promise<number> {
  const dv = await session.read({
    nodeId: `ns=1;s=${assetPath}/speed`,
    attributeId: AttributeIds.Value,
  });
  const v = dv.value.value;
  if (typeof v !== "number") throw new Error(`Expected number, got ${typeof v}`);
  return v;
}

interface OpcuaClientMetrics {
  readonly active: number;
  readonly subscriptions?: number;
}

/** Reads the OPC UA adapter's client metrics from the admin API, as `miravo status` does. */
async function readOpcuaClientMetrics(adminUrl: string): Promise<OpcuaClientMetrics | undefined> {
  const response = await fetch(`${adminUrl}${ADMIN_API_PREFIX}/metrics`, {
    headers: { authorization: `Basic ${btoa("admin:admin")}` },
  });
  const body = (await response.json()) as {
    adapters: Array<{ name: string; metrics: { clients?: OpcuaClientMetrics } }>;
  };
  return body.adapters.find((adapter) => adapter.name === "opcua")?.metrics.clients;
}

async function waitForOpcuaClients(
  adminUrl: string,
  expected: OpcuaClientMetrics,
): Promise<OpcuaClientMetrics | undefined> {
  const deadline = Date.now() + 5_000;
  let last = await readOpcuaClientMetrics(adminUrl);
  while (Date.now() < deadline) {
    if (last?.active === expected.active && last.subscriptions === expected.subscriptions) {
      return last;
    }
    await Bun.sleep(50);
    last = await readOpcuaClientMetrics(adminUrl);
  }
  return last;
}

describeIfTcp("OPC UA concurrent-client e2e", () => {
  let runtime: RuntimeHandle | undefined;

  test("setup: start miravo runtime with OPC UA", async () => {
    runtime = await startRuntime();
    expect(runtime.opcuaPort).toBeGreaterThan(0);
  }, 30_000);

  test("/api/metrics reports OPC UA sessions and subscriptions, and drops them on disconnect", async () => {
    if (!runtime) return;
    const rt = runtime;
    expect(await readOpcuaClientMetrics(rt.adminUrl)).toEqual({ active: 0, subscriptions: 0 });

    const a = await connectClient(rt.opcuaPort);
    const b = await connectClient(rt.opcuaPort);
    const subscription = ClientSubscription.create(a.session, {
      requestedPublishingInterval: 100,
      requestedLifetimeCount: 100,
      requestedMaxKeepAliveCount: 10,
      maxNotificationsPerPublish: 10,
      publishingEnabled: true,
      priority: 1,
    });
    await new Promise<void>((resolve) => subscription.once("started", () => resolve()));
    await subscription.monitor(
      { nodeId: `ns=1;s=${rt.instancePath}/speed`, attributeId: AttributeIds.Value },
      { samplingInterval: 100, queueSize: 1, discardOldest: true },
      TimestampsToReturn.Both,
    );

    expect(await waitForOpcuaClients(rt.adminUrl, { active: 2, subscriptions: 1 })).toEqual({
      active: 2,
      subscriptions: 1,
    });

    await subscription.terminate();
    await closeClient(a.client, a.session);
    await closeClient(b.client, b.session);
    expect(await waitForOpcuaClients(rt.adminUrl, { active: 0, subscriptions: 0 })).toEqual({
      active: 0,
      subscriptions: 0,
    });
  }, 30_000);

  test("20 clients connect concurrently and all read a value", async () => {
    if (!runtime) return;
    const rt = runtime;
    const N = 20;
    const handles = await Promise.all(Array.from({ length: N }, () => connectClient(rt.opcuaPort)));
    try {
      const values = await Promise.all(
        handles.map(({ session }) => readSpeed(session, rt.instancePath)),
      );
      expect(values).toHaveLength(N);
      for (const v of values) {
        expect(typeof v).toBe("number");
        expect(Number.isFinite(v)).toBe(true);
      }
      console.log(`  ✓  ${N} concurrent clients read speed; sample: ${values[0]?.toFixed(2)}`);
    } finally {
      await Promise.all(handles.map(({ client, session }) => closeClient(client, session)));
    }
  }, 30_000);

  test("client disconnects cleanly and reconnects — reads succeed after reconnect", async () => {
    if (!runtime) return;
    const { client: c1, session: s1 } = await connectClient(runtime.opcuaPort);
    const before = await readSpeed(s1, runtime.instancePath);
    await closeClient(c1, s1);
    console.log(`  ✓  Client read ${before.toFixed(2)} before clean disconnect`);

    const { client: c2, session: s2 } = await connectClient(runtime.opcuaPort);
    try {
      const after = await readSpeed(s2, runtime.instancePath);
      expect(typeof after).toBe("number");
      console.log(`  ✓  Reconnected client read ${after.toFixed(2)}`);
    } finally {
      await closeClient(c2, s2);
    }
  }, 20_000);

  test("unclean disconnect stress: 15 zombie sessions exhaust old default (10) — new client still connects", async () => {
    if (!runtime) return;
    const rt = runtime;
    // node-opcua default maxSessions is 10; our fix sets it to 500.
    // makeZombieClient() uses keepPendingSessionsOnDisconnect:true so client.disconnect()
    // skips CloseSession — the server retains each session slot for ~30 s (session watchdog).
    // With the old default, the 11th slot is unavailable → connectClient() throws
    // BadTooManySessions → test fails.
    const ZOMBIE_COUNT = 15; // intentionally > old default of 10

    const zombies = await Promise.all(
      Array.from({ length: ZOMBIE_COUNT }, async () => {
        const client = makeZombieClient();
        await client.connect(`opc.tcp://127.0.0.1:${rt.opcuaPort}`);
        const session = await client.createSession();
        return { client, session };
      }),
    );
    await Promise.all(zombies.map(({ client }) => client.disconnect().catch(() => {})));
    console.log(`  ✓  ${ZOMBIE_COUNT} zombie sessions dropped (linger on server for ~30 s)`);

    const { client: fresh, session: freshSession } = await connectClient(runtime.opcuaPort);
    try {
      const v = await readSpeed(freshSession, runtime.instancePath);
      expect(typeof v).toBe("number");
      console.log(
        `  ✓  Client #${ZOMBIE_COUNT + 1} connected and read ${v.toFixed(2)} while ${ZOMBIE_COUNT} zombie sessions hold server slots`,
      );
    } finally {
      await closeClient(fresh, freshSession);
    }
  }, 30_000);

  test("10 sequential connect/read/disconnect cycles complete without error", async () => {
    if (!runtime) return;
    for (let i = 0; i < 10; i++) {
      const { client, session } = await connectClient(runtime.opcuaPort);
      const v = await readSpeed(session, runtime.instancePath);
      expect(typeof v).toBe("number");
      await closeClient(client, session);
    }
    console.log("  ✓  10 sequential connect-read-disconnect cycles completed");
  }, 30_000);

  test("teardown: stop miravo runtime", async () => {
    if (runtime) await stopRuntime(runtime);
  }, 15_000);
});
