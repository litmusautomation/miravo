import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PersistedState } from "@miravo/shared";
import type { TCPSocketListener } from "bun";
import { ReadinessSchema } from "./readiness.ts";

const entry = resolve(import.meta.dir, "../../index.ts");
const homes: string[] = [];
const children = new Set<number>();
afterEach(async () => {
  for (const pid of children) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  children.clear();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function newHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "miravo-auto-ports-"));
  homes.push(home);
  return home;
}

function spawnStart(home: string, extra: string[] = [], env: Record<string, string> = {}) {
  return Bun.spawn({
    cmd: [
      process.execPath,
      entry,
      "start",
      "-t",
      "smart-factory",
      "--name",
      "auto-test",
      "-d",
      "--json",
      "--auto-ports",
      "--no-ui",
      "--no-auth",
      "--tick",
      "20",
      ...extra,
    ],
    env: { ...process.env, MIRAVO_HOME: home, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function runStart(home: string, extra: string[] = [], env: Record<string, string> = {}) {
  const proc = spawnStart(home, extra, env);
  const guard = setTimeout(() => proc.kill("SIGTERM"), 35_000);
  try {
    const [stdout, stderr, exit] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(stdout.trim().split("\n")).toHaveLength(1);
    return { stdout, stderr, exit };
  } finally {
    clearTimeout(guard);
  }
}

async function start(home: string, extra: string[] = [], env: Record<string, string> = {}) {
  const { stdout, stderr, exit } = await runStart(home, extra, env);
  expect(exit, stderr).toBe(0);
  const result = ReadinessSchema.parse(JSON.parse(stdout));
  if (result.status !== "ready") throw new Error(result.error.message);
  children.add(result.pid);
  expect(result).toMatchObject({ schemaVersion: 1, seed: expect.any(Number), speed: 1 });
  expect(result.templateIds).toContain("smart-factory");
  expect(new URL(result.adminUrl).port).not.toBe("0");
  expect(new URL(result.adminUrl).hostname).toBe("127.0.0.1");
  const files = await Array.fromAsync(new Bun.Glob("startup-*.json*").scan(home));
  expect(files).toEqual([]);
  return result;
}

async function stop(home: string, pid: number): Promise<void> {
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 5_000;
  while (await Bun.file(join(home, "detached.json")).exists()) {
    if (Date.now() > deadline) throw new Error("Factory failed to stop");
    await Bun.sleep(25);
  }
  children.delete(pid);
}

test("two isolated homes restore all local listeners with yesterday's ports occupied and preserve disabled adapters", async () => {
  const blockers: TCPSocketListener<undefined>[] = [];
  try {
    for (let i = 0; i < 2; i++) {
      const home = await newHome();
      const first = await start(home, ["--modbus", "--opcua", "--sparkplug", "--s7"]);
      const pointer = await Bun.file(join(home, "detached.json")).json();
      expect(pointer).toMatchObject({
        pid: first.pid,
        processId: first.processId,
        adminPort: Number(new URL(first.adminUrl).port),
      });
      if (i === 1) {
        const disabled = await fetch(`${first.adminUrl}/api/commands`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "disableAdapter", adapter: "modbus" }),
        });
        expect(await disabled.json()).toMatchObject({ success: true });
      }
      await stop(home, first.pid);
      blockers.push(
        Bun.listen({
          hostname: "127.0.0.1",
          port: Number(new URL(first.adminUrl).port),
          socket: { data() {} },
        }),
      );
      const saved = (await Bun.file(join(home, "state/auto-test.json")).json()) as PersistedState;
      for (const adapter of saved.adapters) {
        expect(adapter.config["port"]).toBeGreaterThan(0);
        expect(adapter.config).not.toHaveProperty("deadlineMs");
        blockers.push(
          Bun.listen({
            hostname: "127.0.0.1",
            port: Number(adapter.config["port"]),
            socket: { data() {} },
          }),
        );
      }
      const restarted = await start(home);
      if (i === 1) expect(restarted.protocols).not.toHaveProperty("modbus");
      for (const protocol of ["mqtt", "modbus", "opcua", "sparkplug", "s7"]) {
        if (i === 1 && protocol === "modbus") continue;
        const endpoint = new URL(restarted.protocols[protocol] ?? "");
        const socket = await Bun.connect({
          hostname: endpoint.hostname,
          port: Number(endpoint.port),
          socket: { data() {} },
        });
        socket.end();
        expect(blockers.map((b) => b.port)).not.toContain(Number(endpoint.port));
      }
      const manifest = (await (await fetch(`${restarted.adminUrl}/api/manifest`)).json()) as {
        protocols: Record<string, { port?: number }>;
      };
      for (const [name, url] of Object.entries(restarted.protocols)) {
        expect(manifest.protocols[name]?.port).toBe(Number(new URL(url).port));
      }
    }
  } finally {
    for (const blocker of blockers) blocker.stop(true);
  }
}, 60_000);

test("CLI ports beat explicit environment ports; environment conflicts fail without a pointer or damage to the listener", async () => {
  const blocker = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    const env = { MIRAVO_MQTT_PORT: String(blocker.port) };
    const ready = await start(await newHome(), ["--mqtt-port", "0"], env);
    expect(Number(new URL(ready.protocols["mqtt"] ?? "").port)).not.toBe(blocker.port);
    const failedHome = await newHome();
    const failed = await runStart(failedHome, [], env);
    expect(failed.exit).not.toBe(0);
    expect(JSON.parse(failed.stdout)).toMatchObject({
      schemaVersion: 1,
      status: "error",
      error: { message: expect.stringContaining("mqtt"), hint: expect.stringContaining("port") },
    });
    expect(await Bun.file(join(failedHome, "detached.json")).exists()).toBe(false);
    expect(await Array.fromAsync(new Bun.Glob("startup-*.json*").scan(failedHome))).toEqual([]);
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port: blocker.port,
      socket: { data() {} },
    });
    socket.end();
  } finally {
    blocker.stop(true);
  }
}, 30_000);

test("auto ports preserve an external publisher destination and redact broker credentials", async () => {
  const broker = await start(await newHome());
  const endpoint = new URL(broker.protocols["mqtt"] ?? "");
  endpoint.username = "startup-user";
  endpoint.password = "startup-secret";
  const publisherHome = await newHome();
  const publisher = await start(publisherHome, [
    "--mqtt-mode",
    "external",
    "--mqtt-url",
    endpoint.href,
  ]);
  expect(publisher.protocols["mqtt"]).toBe(broker.protocols["mqtt"]);
  expect(JSON.stringify(publisher)).not.toContain("startup-secret");
  expect(JSON.stringify(publisher)).not.toContain("startup-user");
  const state = (await Bun.file(
    join(publisherHome, "state/auto-test.json"),
  ).json()) as PersistedState;
  expect(state.adapters.find((adapter) => adapter.name === "mqtt")?.config["external"]).toBe(
    broker.protocols["mqtt"],
  );
}, 20_000);

test("a Sparkplug publisher waiting for primary-host/birth readiness never reports ready; interruption cleans its owned child", async () => {
  const home = await newHome();
  const proc = spawnStart(home, ["--sparkplug", "--sparkplug-primary-host", "missing-host"]);
  const stdout = new Response(proc.stdout).text();
  const stderr = new Response(proc.stderr).text();
  try {
    const deadline = Date.now() + 10_000;
    while (true) {
      const log = Bun.file(join(home, "detached.log"));
      if ((await log.exists()) && (await log.text()).includes("admin server ready")) break;
      if (Date.now() > deadline) throw new Error("Child did not reach admin startup");
      await Bun.sleep(25);
    }
    await Bun.sleep(250);
    expect(proc.exitCode).toBeNull();
    expect(await Bun.file(join(home, "detached.json")).exists()).toBe(false);
    proc.kill("SIGTERM");
    expect(await proc.exited).not.toBe(0);
    expect(JSON.parse(await stdout)).toMatchObject({
      schemaVersion: 1,
      status: "error",
      error: { message: expect.stringContaining("interrupted") },
    });
    await stderr;
    expect(await Array.fromAsync(new Bun.Glob("startup-*.json*").scan(home))).toEqual([]);
  } finally {
    if (proc.exitCode === null) proc.kill("SIGTERM");
    await proc.exited;
    const pointer = Bun.file(join(home, "detached.json"));
    if (await pointer.exists()) children.add(((await pointer.json()) as { pid: number }).pid);
  }
}, 15_000);
