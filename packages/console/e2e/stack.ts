import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import getPort, { portNumbers } from "get-port";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const consoleRoot = fileURLToPath(new URL("../", import.meta.url));

const pick = (from: number, to: number) => getPort({ port: portNumbers(from, to) });

interface Owned {
  readonly servers: Server[];
  readonly home: string;
}

const running = new Set<Owned>();
const starting = new Set<Promise<unknown>>();
let halted = false;
const shutdown = new AbortController();
const REQUEST_MS = 2_000;

function assertNotHalted(): void {
  if (halted) throw new Error("Stack startup cancelled.");
}

interface Server {
  readonly name: string;
  readonly proc: ReturnType<typeof Bun.spawn>;
  readonly log: string[];
}

export interface Stack {
  readonly adminUrl: string;
  readonly consoleUrl: string;
  stop(): Promise<void>;
  logs(): string;
}

async function waitFor(
  url: string,
  timeoutMs: number,
  what: string,
  servers: Server[],
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    assertNotHalted();
    const dead = servers.find((s) => s.proc.exitCode !== null);
    if (dead)
      throw new Error(`${dead.name} exited with ${dead.proc.exitCode}\n${dead.log.join("")}`);
    try {
      const signal = AbortSignal.any([
        shutdown.signal,
        AbortSignal.timeout(Math.max(1, Math.min(REQUEST_MS, deadline - Date.now()))),
      ]);
      if ((await fetch(url, { signal })).status < 500) return;
    } catch {}
    await Bun.sleep(200);
  }
  throw new Error(`${what} did not answer at ${url} within ${timeoutMs}ms`);
}

function spawn(name: string, cmd: string[], cwd: string, env: Record<string, string>): Server {
  const log: string[] = [];
  const proc = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  for (const stream of [proc.stdout, proc.stderr] as ReadableStream<Uint8Array>[]) {
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        log.push(decoder.decode(chunk));
        if (log.length > 200) log.shift();
      }
    })();
  }
  return { name, proc, log };
}

export function startStack(options: StackOptions): Promise<Stack> {
  const started = launchStack(options).finally(() => starting.delete(started));
  starting.add(started);
  return started;
}

interface StackOptions {
  anonymous: boolean;
  ports: {
    admin: [number, number];
    console: [number, number];
    opcua: [number, number];
    mqtt: [number, number];
    modbus: [number, number];
  };
}

async function launchStack(options: StackOptions): Promise<Stack> {
  const { ports } = options;
  const admin = await pick(...ports.admin);
  const consolePort = await pick(...ports.console);
  const [opcuaPort, mqttPort, modbusPort] = [
    await pick(...ports.opcua),
    await pick(...ports.mqtt),
    await pick(...ports.modbus),
  ];
  assertNotHalted();
  const home = join(tmpdir(), `miravo-e2e-${admin}`);
  const adminUrl = `http://127.0.0.1:${admin}`;
  const consoleUrl = `http://localhost:${consolePort}`;
  const servers = [
    spawn(
      options.anonymous ? "anonymous server" : "server",
      [
        "bun",
        "run",
        "packages/cli/src/index.ts",
        "start",
        "--template",
        "smart-factory",
        "--admin-port",
        String(admin),
        "--opcua-port",
        String(opcuaPort),
        "--mqtt-port",
        String(mqttPort),
        "--modbus-port",
        String(modbusPort),
        ...(options.anonymous ? ["--no-auth"] : []),
        "--fresh",
        "--seed",
        "42",
        "--no-ui",
      ],
      repoRoot,
      { MIRAVO_HOME: home, ...(options.anonymous ? {} : { MIRAVO_ADMIN_PASSWORD: "admin" }) },
    ),
    spawn(
      "console",
      ["bun", "run", "dev", "--port", String(consolePort), "--strictPort"],
      consoleRoot,
      { MIRAVO_API_URL: adminUrl },
    ),
  ];
  const owned = { servers, home };
  running.add(owned);
  try {
    await Promise.all([
      waitFor(`${adminUrl}/api/healthz`, 60_000, "server", servers),
      waitFor(consoleUrl, 60_000, "console", servers),
    ]);
  } catch (error) {
    await stopServers(owned);
    throw error;
  }
  return {
    adminUrl,
    consoleUrl,
    stop: () => stopServers(owned),
    logs: () => servers.map((s) => `--- ${s.name}\n${s.log.join("")}`).join("\n"),
  };
}

export async function haltStacks(): Promise<void> {
  halted = true;
  shutdown.abort();
  await Promise.all([...running].map(stopServers));
  await Promise.allSettled([...starting]);
}

const stopping = new WeakMap<Owned, Promise<void>>();

/** Stops a stack once, however many paths (startup failure, cancellation, teardown) ask for it. */
function stopServers(owned: Owned): Promise<void> {
  let stopped = stopping.get(owned);
  if (!stopped) {
    stopped = stopNow(owned);
    stopping.set(owned, stopped);
  }
  return stopped;
}

async function stopNow(owned: Owned): Promise<void> {
  running.delete(owned);
  const { servers, home } = owned;
  for (const s of servers) s.proc.kill("SIGTERM");
  await Promise.race([Promise.all(servers.map((s) => s.proc.exited)), Bun.sleep(5_000)]);
  for (const s of servers) if (s.proc.exitCode === null) s.proc.kill("SIGKILL");
  await Promise.all(servers.map((s) => s.proc.exited));
  rmSync(home, { recursive: true, force: true });
}
