import { expect, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withEnvVar } from "../../commands/cli-test-setup.ts";
import { clientFixture, scalarValues, silentListener } from "./client-fixture.ts";
import { probeOpcua } from "./opcua.ts";
import { OPCUA_WORKER_ARG } from "./opcua-messages.ts";

// Both SDK imports must run in fresh processes so hostname caching cannot hide the bug.
test("OPC UA starts and the probe reads values when local DNS returns scoped IPv6", async () => {
  const preload = fileURLToPath(
    new URL("../../__tests__/opcua-scoped-ipv6-preload.ts", import.meta.url),
  );
  const script = `
    import { clientFixture } from ${JSON.stringify(import.meta.resolve("./client-fixture.ts"))};
    import { probeOpcua } from ${JSON.stringify(import.meta.resolve("./opcua.ts"))};
    const spawn = Bun.spawn;
    Bun.spawn = (options, ...args) => {
      if (options.cmd?.at(-1) === ${JSON.stringify(OPCUA_WORKER_ARG)}) {
        // The real worker intentionally does not inherit preloads from the environment.
        const [bun, ...argv] = options.cmd;
        return spawn({ ...options, cmd: [bun, '--preload', ${JSON.stringify(preload)}, ...argv] });
      }
      return spawn(options, ...args);
    };
    const f = await clientFixture('opcua');
    try {
      Bun.env.MIRAVO_HOME = f.home;
      const selected = f.selections.filter(({ tag }) => tag.member === 'real');
      const results = await probeOpcua(f.context(6000, selected));
      console.log(JSON.stringify(results));
    } finally {
      await f.close();
    }
  `;
  const caller = Bun.spawn(
    [process.execPath, "--no-env-file", "--preload", preload, "-e", script],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const timer = setTimeout(() => caller.kill("SIGKILL"), 30000);
  try {
    const [status, stdout, stderr] = await Promise.all([
      caller.exited,
      new Response(caller.stdout).text(),
      new Response(caller.stderr).text(),
    ]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(JSON.parse(stdout)).toMatchObject([
      {
        member: "real",
        outcome: { code: "VERIFIED" },
        observations: [
          { value: 1.25, sourceKind: "read" },
          { value: 1.25, sourceKind: "read" },
        ],
      },
    ]);
  } finally {
    clearTimeout(timer);
  }
}, 35000);

// Transparent real TCP forwarding counts OPC UA ReadRequest service frames
// (DefaultBinary encoding ID 631), independently of the client's sample loop.
async function countedReads(port: number) {
  const sockets = new Set<Socket>();
  let reads = 0;
  let connections = 0;
  const server = createServer((downstream) => {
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
    let buffered = Buffer.alloc(0);
    downstream.on("data", (data) => {
      buffered = Buffer.concat([buffered, data]);
      while (buffered.length >= 8) {
        const length = buffered.readUInt32LE(4);
        if (buffered.length < length) break;
        const frame = buffered.subarray(0, length);
        if (
          frame.length >= 28 &&
          frame.toString("ascii", 0, 3) === "MSG" &&
          frame[24] === 1 &&
          frame[25] === 0 &&
          frame.readUInt16LE(26) === 631
        )
          reads++;
        buffered = buffered.subarray(length);
      }
    });
    downstream.pipe(upstream).pipe(downstream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP port");
  return {
    port: address.port,
    get connections() {
      return connections;
    },
    get reads() {
      return reads;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("OPC UA probe reads declared scalar types, quality/timestamps, and restores signals and owned PKI", async () => {
  const f = await clientFixture("opcua");
  if (!f.adapter.port) throw new Error("Expected actual listener port");
  const wire = await countedReads(f.adapter.port);
  const once = () => {};
  process.once("SIGINT", once);
  const before = { int: process.rawListeners("SIGINT"), term: process.rawListeners("SIGTERM") };
  try {
    await writeFile(join(f.home, "unrelated"), "keep");
    const results = await withEnvVar("MIRAVO_HOME", f.home, () =>
      probeOpcua({
        ...f.context(),
        port: wire.port,
        endpoint: `opc.tcp://127.0.0.1:${wire.port}`,
      }),
    );
    expect(results).toHaveLength(7);
    expect(wire.reads).toBe(2);
    for (const [member, value] of scalarValues) {
      const result = results.find((entry) => entry.member === member);
      expect(result?.outcome.code).toBe("VERIFIED");
      expect(result?.observations.map((sample) => sample.value)).toEqual([value, value]);
      expect(
        result?.observations.every(
          (sample) =>
            sample.sourceKind === "read" &&
            String(sample.quality).startsWith("Good") &&
            typeof sample.protocolTimestamp === "string" &&
            Number.isFinite(Date.parse(sample.receivedAt)),
        ),
      ).toBe(true);
    }
    expect(
      results.every(({ observations }) =>
        observations.every(
          (sample) =>
            "serverTimestamp" in sample &&
            typeof sample.serverTimestamp === "string" &&
            Number.isFinite(Date.parse(sample.serverTimestamp)),
        ),
      ),
    ).toBe(true);
    expect(process.rawListeners("SIGINT")).toEqual(before.int);
    expect(process.rawListeners("SIGTERM")).toEqual(before.term);
    expect(await readdir(f.home)).toEqual(["unrelated"]);
  } finally {
    process.removeAllListeners("SIGINT");
    for (const listener of before.int.slice(0, -1)) process.on("SIGINT", listener as () => void);
    await wire.close();
    await f.close();
  }
}, 15000);

test("OPC UA preserves good evidence beside unknown nodes, wrong wire types and malformed maps", async () => {
  const f = await clientFixture("opcua");
  try {
    const real = f.selections.find(({ tag }) => tag.member === "real");
    if (!real) throw new Error("Missing real fixture");
    const selections = [
      real,
      {
        ...real,
        tag: { ...real.tag, member: "missing" },
        address: { nodeId: "ns=1;s=absent-node" },
      },
      { ...real, tag: { ...real.tag, member: "wrong-type", dataType: "Double" } },
      { ...real, tag: { ...real.tag, member: "malformed" }, address: { nodeId: 4 } },
    ];
    const results = await withEnvVar("MIRAVO_HOME", f.home, () =>
      probeOpcua(f.context(5000, selections)),
    );
    expect(results[0]?.observations.map(({ value }) => value)).toEqual([1.25, 1.25]);
    expect(results.map(({ outcome }) => outcome.code)).toEqual([
      "VERIFIED",
      "INVALID_PROTOCOL_RESPONSE",
      "INVALID_PROTOCOL_RESPONSE",
      "INVALID_COVERAGE",
    ]);
    expect(results[1]?.outcome.message).toContain("BadNodeIdUnknown");
    expect(results.slice(1).every(({ observations }) => observations.length === 0)).toBe(true);
    expect(await readdir(f.home)).toEqual([]);
  } finally {
    await f.close();
  }
});

test("OPC UA rejects unsupported security and targets without collecting evidence", async () => {
  const f = await clientFixture("opcua");
  try {
    for (const change of [
      { host: "192.0.2.1", endpoint: "opc.tcp://192.0.2.1:4840", port: 4840 },
      { config: { security: "sign" } },
      { endpoint: `opc.tcp://user:secret@127.0.0.1:${f.adapter.port}` },
    ]) {
      const context = f.context();
      Object.assign(context, change);
      const results = await withEnvVar("MIRAVO_HOME", f.home, () => probeOpcua(context));
      expect(results).toHaveLength(7);
      expect(
        results.every(
          ({ outcome, observations }) =>
            outcome.code === "UNSUPPORTED_PROBE_TARGET" && observations.length === 0,
        ),
      ).toBe(true);
      expect(await readdir(f.home)).toEqual([]);
    }
  } finally {
    await f.close();
  }
});

test("OPC UA connection refusal and silent handshake obey the deadline and release their PKI and signals", async () => {
  const f = await clientFixture("opcua");
  const peer = await silentListener();
  const signals = { int: process.rawListeners("SIGINT"), term: process.rawListeners("SIGTERM") };
  try {
    const start = Date.now();
    const context = {
      ...f.context(2000),
      port: peer.port,
      endpoint: `opc.tcp://127.0.0.1:${peer.port}`,
    };
    const probing = withEnvVar("MIRAVO_HOME", f.home, () => probeOpcua(context));
    while (peer.sockets.size === 0 && Date.now() < context.deadline) await Bun.sleep(5);
    const connected = peer.sockets.size > 0;
    const stalled = await probing;
    expect(connected).toBe(true);
    expect(Date.now() - start).toBeLessThan(2150);
    expect(stalled).toHaveLength(7);
    expect(
      stalled.every(
        ({ outcome, observations }) =>
          outcome.code === "DEADLINE_EXCEEDED" && observations.length === 0,
      ),
    ).toBe(true);
    await peer.close();
    const refused = await withEnvVar("MIRAVO_HOME", f.home, () =>
      probeOpcua({ ...f.context(), port: peer.port, endpoint: context.endpoint }),
    );
    expect(refused).toHaveLength(7);
    expect(refused.every(({ outcome }) => outcome.code === "CONNECTION_FAILED")).toBe(true);
    expect(process.rawListeners("SIGINT")).toEqual(signals.int);
    expect(process.rawListeners("SIGTERM")).toEqual(signals.term);
    expect(await readdir(f.home)).toEqual([]);
  } finally {
    await peer.close();
    await f.close();
  }
});

test("OPC UA preserves one real observation on a between-read deadline and closes its session", async () => {
  const f = await clientFixture("opcua");
  try {
    const results = await withEnvVar("MIRAVO_HOME", f.home, () =>
      probeOpcua({ ...f.context(2500), intervalMs: 5000 }),
    );
    expect(results).toHaveLength(7);
    expect(
      results.every(
        ({ outcome, observations }) =>
          outcome.code === "DEADLINE_EXCEEDED" && observations.length === 1,
      ),
    ).toBe(true);
    expect(await readdir(f.home)).toEqual([]);
    expect(f.adapter.getMetrics().clients?.active).toBe(0);
  } finally {
    await f.close();
  }
});

// Owner: real caller process -> owned worker -> real PKI. Watching the SDK's
// private-key directory identifies actual initialization, not merely spawn time.
// Natural caller exit catches lingering IPC/child handles that a function race hides.
test.each(["abort", "SIGINT", "SIGTERM"] as const)(
  "OPC UA %s during real PKI work removes owned files before return and process exit",
  async (mode) => {
    const f = await clientFixture("opcua");
    if (!f.adapter.port) throw new Error("Expected actual listener port");
    const wire = await countedReads(f.adapter.port);
    const context = {
      ...f.context(),
      port: wire.port,
      endpoint: `opc.tcp://127.0.0.1:${wire.port}`,
    };
    const script = `
    import { existsSync } from 'node:fs';
    import { readdir } from 'node:fs/promises';
    import { join } from 'node:path';
    import { probeOpcua } from ${JSON.stringify(new URL("./opcua.ts", import.meta.url).href)};
    const home = ${JSON.stringify(f.home)};
    const controller = new AbortController();
    const stableListener = () => {};
    process.on('SIGINT', stableListener);
    process.on('SIGTERM', stableListener);
    const before = { int: process.rawListeners('SIGINT'), term: process.rawListeners('SIGTERM') };
    const same = (left, right) => left.length === right.length && left.every((listener, index) => listener === right[index]);
    const context = ${JSON.stringify(context)};
    context.deadline = Date.now() + 5000;
    context.signal = controller.signal;
    const probing = probeOpcua(context);
    let observedPki = false;
    const end = Date.now() + 3000;
    while (Date.now() < end) {
      for (const directory of await readdir(home)) {
        const privateDirectory = join(home, directory, 'own', 'private');
        if (existsSync(privateDirectory) && !existsSync(join(privateDirectory, 'private_key.pem'))) observedPki = true;
      }
      if (observedPki) break;
      await Bun.sleep(1);
    }
    if (!observedPki) throw new Error('Did not observe real PKI initialization');
    const duringListener = () => {};
    process.on('SIGTERM', duringListener);
    before.term.push(duringListener);
    const start = Date.now();
    if (${JSON.stringify(mode)} === 'abort') controller.abort();
    else process.kill(process.pid, ${JSON.stringify(mode)});
    const results = await probing;
    const elapsed = Date.now() - start;
    const filesOnReturn = await readdir(home);
    const stableOnReturn = same(process.rawListeners('SIGINT'), before.int) && same(process.rawListeners('SIGTERM'), before.term);
    let delivered = 0;
    const lateListener = () => { delivered++; };
    process.on('SIGTERM', lateListener);
    const after = process.rawListeners('SIGTERM');
    process.kill(process.pid, 'SIGTERM');
    await Bun.sleep(100);
    console.log(JSON.stringify({ results, observedPki, filesOnReturn, elapsed, stableOnReturn, delivered,
      stableLater: same(process.rawListeners('SIGTERM'), after), filesLater: await readdir(home) }));
  `;
    const caller = Bun.spawn([process.execPath, "--no-env-file", "-e", script], {
      env: { ...Bun.env, MIRAVO_HOME: f.home },
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => caller.kill("SIGKILL"), 20000);
    try {
      const [status, stdout, stderr] = await Promise.all([
        caller.exited,
        new Response(caller.stdout).text(),
        new Response(caller.stderr).text(),
      ]);
      expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
      const report: {
        results: { observations: unknown[]; outcome: { code: string } }[];
        observedPki: boolean;
        filesOnReturn: string[];
        filesLater: string[];
        elapsed: number;
        stableOnReturn: boolean;
        stableLater: boolean;
        delivered: number;
      } = JSON.parse(stdout);
      expect(report.observedPki).toBe(true);
      expect(report.results).toHaveLength(7);
      expect(
        report.results.map(({ outcome, observations }) => ({
          code: outcome.code,
          samples: observations.length,
        })),
      ).toEqual(
        Array.from({ length: 7 }, () => ({
          code: mode === "abort" ? "DEADLINE_EXCEEDED" : "CONNECTION_FAILED",
          samples: 0,
        })),
      );
      expect(report.filesOnReturn).toEqual([]);
      expect(report.filesLater).toEqual([]);
      expect(report.elapsed).toBeLessThan(400);
      expect(report.stableOnReturn).toBe(true);
      expect(report.stableLater).toBe(true);
      expect(report.delivered).toBe(1);
      expect(wire.connections).toBe(0);
      expect(await readdir(f.home)).toEqual([]);
    } finally {
      clearTimeout(timer);
      caller.kill();
      await wire.close();
      await f.close();
    }
  },
  25000,
);

test("OPC UA setup failure restores raw signal handlers and preserves unrelated files", async () => {
  const f = await clientFixture("opcua");
  const signals = { int: process.rawListeners("SIGINT"), term: process.rawListeners("SIGTERM") };
  try {
    const path = join(f.home, "not-a-directory");
    await writeFile(path, "keep");
    const results = await withEnvVar("MIRAVO_HOME", path, () => probeOpcua(f.context()));
    expect(results).toHaveLength(7);
    expect(
      results.every(({ outcome }) => outcome.code === "INTERNAL_ERROR" && outcome.exitCode === 4),
    ).toBe(true);
    expect(process.rawListeners("SIGINT")).toEqual(signals.int);
    expect(process.rawListeners("SIGTERM")).toEqual(signals.term);
    expect(await readFile(path, "utf8")).toBe("keep");
    expect(await readdir(f.home)).toEqual(["not-a-directory"]);
  } finally {
    await f.close();
  }
});
