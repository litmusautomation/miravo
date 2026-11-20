import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withEnvVar } from "../../commands/cli-test-setup.ts";
import { clientFixture, silentListener } from "./client-fixture.ts";
import { probeOpcua } from "./opcua.ts";
import { OPCUA_WORKER_ARG, OpcuaEventSchema } from "./opcua-messages.ts";

const entry = fileURLToPath(new URL("../../index.ts", import.meta.url));

// Owner: worker-side IPC loss. The caller's timeout/signal tests keep the
// parent alive to delete PKI, so they cannot detect an orphaned directory.
test.each(["pki", "final", "ack-deadline"] as const)(
  "OPC UA worker settles %s teardown without an acknowledgement",
  async (phase) => {
    const f = await clientFixture("opcua");
    const port = f.adapter.port;
    if (!port) throw new Error("Expected actual factory listener port");
    const directory = await mkdtemp(join(f.home, "probe-opcua-"));
    await writeFile(join(f.home, "unrelated"), "keep");
    const sockets = new Set<Socket>();
    let connections = 0;
    const wire = createServer((downstream) => {
      connections++;
      const upstream = createConnection({ host: "127.0.0.1", port });
      for (const socket of [downstream, upstream]) {
        sockets.add(socket);
        socket.on("error", () => {
          downstream.destroy();
          upstream.destroy();
        });
        socket.on("close", () => sockets.delete(socket));
      }
      downstream.pipe(upstream).pipe(downstream);
    });
    await new Promise<void>((resolve) => wire.listen(0, "127.0.0.1", resolve));
    const address = wire.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    let finalReceived = false;
    let finalValues: unknown[] = [];
    const child = Bun.spawn({
      cmd: [process.execPath, "--no-env-file", entry, OPCUA_WORKER_ARG],
      cwd: directory,
      env: { NO_COLOR: "1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      serialization: "json",
      ipc(raw: unknown) {
        const message = OpcuaEventSchema.parse(raw);
        if (message.kind === "ready") {
          child.send({
            endpoint: `opc.tcp://127.0.0.1:${address.port}`,
            host: "127.0.0.1",
            port: address.port,
            security: "none",
            samples: 1,
            intervalMs: 0,
            deadline: Date.now() + (phase === "ack-deadline" ? 2000 : 10000),
            directory,
            members: f.selections
              .filter(({ tag }) => tag.member === "real")
              .map(({ tag, address }) => ({
                asset: tag.asset,
                member: tag.member,
                dataType: tag.dataType,
                nodeId: address["nodeId"],
              })),
          });
        } else if (message.kind === "final") {
          finalReceived = true;
          finalValues = message.results.flatMap(({ observations }) =>
            observations.map(({ value }) => value),
          );
          if (phase === "final") child.disconnect();
        }
      },
    });
    const logs = Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
    try {
      if (phase === "pki") {
        const end = Date.now() + 5000;
        const privateDirectory = join(directory, "own", "private");
        while (
          Date.now() < end &&
          child.exitCode === null &&
          (!existsSync(privateDirectory) || existsSync(join(privateDirectory, "private_key.pem")))
        )
          await Bun.sleep(1);
        expect(existsSync(privateDirectory)).toBe(true);
        expect(existsSync(join(privateDirectory, "private_key.pem"))).toBe(false);
        child.disconnect();
      }
      const status = await child.exited;
      const [, stderr] = await logs;
      expect({ status, stderr }).toEqual({ status: 2, stderr: "" });
      expect(finalReceived).toBe(phase !== "pki");
      expect(finalValues).toEqual(phase !== "pki" ? [1.25] : []);
      if (phase === "ack-deadline") {
        expect(existsSync(directory)).toBe(true);
        await rm(directory, { recursive: true });
      }
      expect(existsSync(directory)).toBe(false);
      await Bun.sleep(100);
      expect(connections).toBe(phase !== "pki" ? 1 : 0);
      expect(existsSync(directory)).toBe(false);
      expect(await readFile(join(f.home, "unrelated"), "utf8")).toBe("keep");
      expect(f.adapter.getMetrics().clients?.active).toBe(0);
      const results = await withEnvVar("MIRAVO_HOME", f.home, () =>
        probeOpcua(
          f.context(
            5000,
            f.selections.filter(({ tag }) => tag.member === "real"),
          ),
        ),
      );
      expect(results[0]?.outcome.code).toBe("VERIFIED");
      expect(results[0]?.observations.map(({ value }) => value)).toEqual([1.25, 1.25]);
      expect(await readdir(f.home)).toEqual(["unrelated"]);
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
      await logs;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => wire.close(() => resolve()));
      await f.close();
    }
  },
  15000,
);

test("OPC UA worker exits on parent loss before a request without creating files", async () => {
  const home = await mkdtemp(join(tmpdir(), "miravo-opcua-invocation-"));
  let ready = false;
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", entry, OPCUA_WORKER_ARG],
    cwd: home,
    env: { NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
    serialization: "json",
    ipc(raw: unknown) {
      if (OpcuaEventSchema.parse(raw).kind === "ready") {
        ready = true;
        child.disconnect();
      }
    },
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
  try {
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(ready).toBe(true);
    expect({ status, stdout, stderr }).toEqual({ status: 2, stdout: "", stderr: "" });
    expect(await readdir(home)).toEqual([]);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    await rm(home, { recursive: true, force: true });
  }
});

test.each(["sibling", "symlink", "occupied"] as const)(
  "OPC UA worker refuses %s PKI ownership without touching unrelated files",
  async (kind) => {
    const home = await mkdtemp(join(tmpdir(), "miravo-opcua-invocation-"));
    const owned = await mkdtemp(join(home, "probe-opcua-"));
    const other = await mkdtemp(join(home, "probe-opcua-"));
    await writeFile(join(home, "unrelated"), "keep");
    let directory = kind === "sibling" ? other : owned;
    if (kind === "symlink") {
      directory = join(home, "probe-opcua-linked");
      await symlink(owned, directory, process.platform === "win32" ? "junction" : "dir");
    } else if (kind === "occupied") await writeFile(join(owned, "unrelated"), "keep");
    let connections = 0;
    const peer = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
    const address = peer.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const child = Bun.spawn({
      cmd: [process.execPath, "--no-env-file", entry, OPCUA_WORKER_ARG],
      cwd: kind === "symlink" ? directory : owned,
      env: { NO_COLOR: "1" },
      stdout: "pipe",
      stderr: "pipe",
      serialization: "json",
      ipc(raw: unknown) {
        const message = OpcuaEventSchema.parse(raw);
        if (message.kind === "ready")
          child.send({
            endpoint: `opc.tcp://127.0.0.1:${address.port}`,
            host: "127.0.0.1",
            port: address.port,
            security: "none",
            samples: 1,
            intervalMs: 0,
            deadline: Date.now() + 2000,
            directory,
            members: [
              { asset: "pump-001", member: "value", dataType: "Float", nodeId: "ns=1;s=value" },
            ],
          });
        else if (message.kind === "final") child.disconnect();
      },
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
    try {
      const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(status).toBe(4);
      expect(stdout).toBe("");
      expect(stderr).toContain("OPC UA worker failed");
      expect(connections).toBe(0);
      expect(await readdir(other)).toEqual([]);
      expect(await readdir(owned)).toEqual(kind === "occupied" ? ["unrelated"] : []);
      expect(await readFile(join(home, "unrelated"), "utf8")).toBe("keep");
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
      await new Promise<void>((resolve) => peer.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    }
  },
);

test("private OPC UA worker route requires IPC and never enters normal CLI startup", async () => {
  const home = await mkdtemp(join(tmpdir(), "miravo-opcua-invocation-"));
  const child = Bun.spawn([process.execPath, "--no-env-file", entry, OPCUA_WORKER_ARG], {
    cwd: home,
    env: { MIRAVO_HOME: home },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
  try {
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(status).toBe(4);
    expect(stdout).toBe("");
    expect(stderr).toContain("requires an owned IPC parent");
    expect(await readdir(home)).toEqual([]);
  } finally {
    clearTimeout(timer);
    child.kill();
    await rm(home, { recursive: true, force: true });
  }
});

test.each(["security", "remote", "credentials"] as const)(
  "private OPC UA route rejects %s IPC input before SDK work",
  async (kind) => {
    const home = await mkdtemp(join(tmpdir(), "miravo-opcua-invocation-"));
    const peer = await silentListener();
    let ready = false;
    let connected = false;
    const host = kind === "remote" ? "192.0.2.1" : "127.0.0.1";
    const request = {
      endpoint: `opc.tcp://${host}:${peer.port}`,
      host,
      port: peer.port,
      security: kind === "security" ? "sign" : "none",
      samples: 1,
      intervalMs: 0,
      deadline: Date.now() + 5000,
      directory: home,
      members: [{ asset: "pump-001", member: "value", dataType: "Float", nodeId: "ns=1;s=value" }],
      ...(kind === "credentials" ? { adminPassword: "never-log-this-secret" } : {}),
    };
    const child = Bun.spawn({
      cmd: [process.execPath, "--no-env-file", entry, OPCUA_WORKER_ARG],
      cwd: home,
      env: { MIRAVO_HOME: home },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      serialization: "json",
      ipc(message: unknown) {
        if (
          typeof message === "object" &&
          message &&
          "kind" in message &&
          message.kind === "ready"
        ) {
          ready = true;
          child.send(request);
        }
      },
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
    try {
      const checking = (async () => {
        while (child.exitCode === null) {
          connected ||= peer.sockets.size > 0;
          await Bun.sleep(5);
        }
      })();
      const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      await checking;
      expect(ready).toBe(true);
      expect(status).toBe(4);
      expect(stdout).toBe("");
      expect(stderr).toContain("OPC UA worker failed");
      expect(stderr).not.toContain("never-log-this-secret");
      expect(connected).toBe(false);
      expect(await readdir(home)).toEqual([]);
    } finally {
      clearTimeout(timer);
      child.kill();
      await peer.close();
      await rm(home, { recursive: true, force: true });
    }
  },
);
