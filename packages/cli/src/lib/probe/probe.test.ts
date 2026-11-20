import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { withEnvVar } from "../../commands/cli-test-setup.ts";
import { clientFixture } from "./client-fixture.ts";
import { factory } from "./probe-fixture.ts";
import { runProbe } from "./run.ts";

test("Modbus collects N real constant reads, decodes declared wire types and preserves missing-member failure", async () => {
  const f = await factory();
  try {
    f.transformManifest((manifest) => ({
      ...manifest,
      protocols: { ...manifest.protocols, modbus: { enabled: true, port: 9 } },
    }));
    const before = f.modbus.getMetrics().clients?.reads ?? 0;
    const result = await f.run({
      protocol: "modbus",
      members: ["pressure", "running", "count", "missing"],
      samples: 3,
    });
    expect(result).toMatchObject({
      schemaVersion: 1,
      outcome: { code: "MEMBER_NOT_FOUND", exitCode: 3 },
    });
    expect(result.endpoint).toBe(`modbus://127.0.0.1:${f.modbus.port}`);
    expect(result.outcome.exitCode).toBe(3);
    expect(result.results.find((entry) => entry.member === "missing")?.outcome.code).toBe(
      "MEMBER_NOT_FOUND",
    );
    for (const [member, value] of [
      ["pressure", 3.25],
      ["running", true],
      ["count", 7],
    ] as const) {
      const entry = result.results.find((candidate) => candidate.member === member);
      expect(entry?.outcome.code).toBe("VERIFIED");
      expect(entry?.observations.map((sample) => sample.value)).toEqual([value, value, value]);
      expect(
        entry?.observations.every(
          (sample) =>
            sample.sourceKind === "read" && Number.isFinite(Date.parse(sample.receivedAt)),
        ),
      ).toBe(true);
    }
    expect((f.modbus.getMetrics().clients?.reads ?? 0) - before).toBe(9);
  } finally {
    await f.close();
  }
});

test("CLI discovers its pointer target and forwards repeated members and default samples to real Modbus reads", async () => {
  const f = await factory();
  const home = await mkdtemp(join(tmpdir(), "miravo-probe-pointer-"));
  const pointerPath = join(home, "detached.json");
  const pointer = JSON.stringify({
    pid: process.pid,
    processId: "probe-factory",
    hostname: hostname(),
    adminHost: "127.0.0.1",
    adminPort: Number(new URL(f.adminUrl).port),
    startedAt: new Date().toISOString(),
  });
  const env: NodeJS.ProcessEnv = {
    ...Bun.env,
    CI: "1",
    MIRAVO_HOME: home,
    MIRAVO_ADMIN_PASSWORD: "probe-secret",
  };
  delete env["MIRAVO_ADMIN_URL"];
  try {
    await Bun.write(pointerPath, pointer);
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(new URL("../../index.ts", import.meta.url)),
        "probe",
        "modbus",
        "--asset",
        f.asset,
        "--member",
        "pressure",
        "--member",
        "running",
        "--interval-ms",
        "10",
        "--timeout-ms",
        "1000",
        "--json",
      ],
      {
        stdout: "pipe",
        stderr: "pipe",
        env,
      },
    );
    const text = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    const result = JSON.parse(text);
    expect(result).toMatchObject({
      schemaVersion: 1,
      protocol: "modbus",
      outcome: { code: "VERIFIED", exitCode: 0 },
    });
    expect(result.results).toMatchObject([
      { member: "pressure", observations: [{ value: 3.25 }, { value: 3.25 }] },
      { member: "running", observations: [{ value: true }, { value: true }] },
    ]);
    expect(f.modbus.getMetrics().clients?.reads).toBe(4);
    expect(await Bun.file(pointerPath).text()).toBe(pointer);
  } finally {
    await f.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("CLI selects OPC UA and S7 clients using discovered runtime endpoints", async () => {
  for (const protocol of ["opcua", "s7"] as const) {
    const f = await clientFixture(protocol);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === `${ADMIN_API_PREFIX}/state`) return Response.json(f.engine.getState());
        if (path === `${ADMIN_API_PREFIX}/manifest`) return Response.json(f.engine.getManifest());
        return new Response(null, { status: 404 });
      },
    });
    try {
      const tag = f.selections.find((entry) => entry.tag.member === "double")?.tag;
      if (!tag) throw new Error(`Missing ${protocol} fixture coverage`);
      const child = Bun.spawn(
        [
          process.execPath,
          fileURLToPath(new URL("../../index.ts", import.meta.url)),
          "probe",
          protocol,
          "--asset",
          tag.asset,
          "--member",
          tag.member,
          "--admin-url",
          `http://127.0.0.1:${server.port}`,
          "--samples",
          "1",
          "--timeout-ms",
          "8000",
          "--json",
        ],
        { stdout: "pipe", stderr: "pipe", env: { ...Bun.env, CI: "1", MIRAVO_HOME: f.home } },
      );
      const text = await new Response(child.stdout).text();
      const stderr = await new Response(child.stderr).text();
      expect({ exit: await child.exited, stderr }).toEqual({ exit: 0, stderr: "" });
      expect(JSON.parse(text)).toMatchObject({
        protocol,
        outcome: { code: "VERIFIED", exitCode: 0 },
        results: [{ member: "double", observations: [{ value: -42.125, sourceKind: "read" }] }],
      });
    } finally {
      server.stop(true);
      await f.close();
    }
  }
});

test("MQTT uses actual retained wire evidence, supports published properties and never fabricates repeated samples", async () => {
  const f = await factory();
  try {
    expect(
      (
        await f.engine.execute({
          type: "setMember",
          assetId: f.asset,
          member: "pressure",
          value: 99,
        })
      ).success,
    ).toBe(true);
    expect(f.engine.runtime.getAsset(f.asset)?.members.get("pressure")?.value).toBe(99);
    const once = await f.run({
      protocol: "mqtt",
      members: ["pressure", "label", "unpublished", "missing"],
      samples: 1,
    });
    expect(once.outcome.exitCode).toBe(3);
    const pressure = once.results.find((entry) => entry.member === "pressure");
    expect(pressure?.outcome.code).toBe("VERIFIED");
    expect(pressure?.observations).toMatchObject([
      { value: 3.25, sourceKind: "retained", quality: "good" },
    ]);
    expect(typeof pressure?.observations[0]?.protocolTimestamp).toBe("number");
    expect(once.results.find((entry) => entry.member === "label")?.observations[0]?.value).toBe(
      "true",
    );
    expect(once.results.find((entry) => entry.member === "unpublished")?.outcome.code).toBe(
      "MEMBER_NOT_PUBLISHED",
    );
    expect(once.results.find((entry) => entry.member === "missing")?.outcome.code).toBe(
      "MEMBER_NOT_FOUND",
    );
    const start = Date.now();
    const twice = await f.run({ protocol: "mqtt", members: ["label"], samples: 2, timeoutMs: 180 });
    expect(Date.now() - start).toBeLessThan(600);
    expect(twice.outcome).toMatchObject({ code: "INSUFFICIENT_OBSERVATIONS", exitCode: 2 });
    expect(twice.results[0]?.observations).toHaveLength(1);
    expect(twice.results[0]?.observations[0]).toMatchObject({
      value: "true",
      sourceKind: "retained",
    });
  } finally {
    await f.close();
  }
});

test("plain MQTT parses by declared type and counts new publications, not sampling timers", async () => {
  const f = await factory("plain");
  try {
    const plain = await f.run({
      protocol: "mqtt",
      members: ["label", "running", "count"],
      samples: 1,
    });
    expect(plain.outcome.code).toBe("VERIFIED");
    expect(plain.results.map((result) => result.observations[0]?.value)).toEqual(["true", true, 7]);
    expect(
      plain.results.every((result) => result.observations[0]?.protocolTimestamp === undefined),
    ).toBe(true);
    const pending = f.run({ protocol: "mqtt", members: ["wave"], samples: 3, timeoutMs: 1000 });
    await f.waitForSubscription();
    expect((await f.engine.execute({ type: "resume" })).success).toBe(true);
    const live = await pending;
    expect(live.outcome.code).toBe("VERIFIED");
    expect(live.results[0]?.observations).toHaveLength(3);
    expect(live.results[0]?.observations[0]?.sourceKind).toBe("retained");
    expect(live.results[0]?.observations.slice(1).map((entry) => entry.sourceKind)).toEqual([
      "data",
      "data",
    ]);
    expect(new Set(live.results[0]?.observations.map((entry) => entry.value)).size).toBe(3);
  } finally {
    await f.close();
  }
});

test("discovery refuses unsupported, disabled and unsettled targets before opening a protocol connection", async () => {
  const f = await factory();
  try {
    const original = f.engine.getState();
    const mqtt = original.availableAdapters?.find((entry) => entry.name === "mqtt");
    if (!mqtt) throw new Error("Missing MQTT fixture adapter");
    for (const [overrides, expectedCode] of [
      [{ enabled: false }, "ADAPTER_UNAVAILABLE"],
      [{ pending: true }, "ADAPTER_UNAVAILABLE"],
      [{ config: { ...mqtt.config, embedded: false } }, "UNSUPPORTED_PROBE_TARGET"],
      [{ config: { ...mqtt.config, credentialsConfigured: true } }, "UNSUPPORTED_PROBE_TARGET"],
      [
        { config: { ...mqtt.config, external: "mqtt://127.0.0.1:1883" } },
        "UNSUPPORTED_PROBE_TARGET",
      ],
      [{ config: { ...mqtt.config, host: "0.0.0.0" } }, "UNSUPPORTED_PROBE_TARGET"],
      [{ endpoint: "mqtt://192.0.2.1:1883" }, "UNSUPPORTED_PROBE_TARGET"],
      [{ endpoint: "mqtts://127.0.0.1:1883" }, "UNSUPPORTED_PROBE_TARGET"],
      [{ endpoint: "mqtt://user:secret@localhost:1883" }, "UNSUPPORTED_PROBE_TARGET"],
    ] as const) {
      f.transformState(() => ({ ...original, availableAdapters: [{ ...mqtt, ...overrides }] }));
      const result = await f.run({ protocol: "mqtt", members: ["pressure"], samples: 1 });
      expect(result.outcome.code).toBe(expectedCode);
      expect(result.results).toEqual([]);
      expect(JSON.stringify(result)).not.toContain("secret");
      expect(f.mqtt.getMetrics().clients?.active).toBe(0);
    }
    const denied = await withEnvVar("MIRAVO_ADMIN_PASSWORD", "wrong", () =>
      runProbe({ protocol: "modbus", asset: f.asset, members: ["pressure"], adminUrl: f.adminUrl }),
    );
    expect(denied.outcome).toMatchObject({ code: "CONNECTION_FAILED", exitCode: 2 });
    expect(f.modbus.getMetrics().clients?.reads).toBe(0);
  } finally {
    await f.close();
  }
});

test("one deadline bounds pull spacing and preserves already captured reads beside coverage failures", async () => {
  const f = await factory();
  try {
    const started = Date.now();
    const result = await f.run({
      protocol: "modbus",
      members: ["pressure", "label"],
      samples: 2,
      intervalMs: 1000,
      timeoutMs: 100,
    });
    expect(Date.now() - started).toBeLessThan(500);
    expect(result.outcome.exitCode).toBe(3);
    expect(result.results.find((entry) => entry.member === "label")?.outcome.code).toBe(
      "INVALID_COVERAGE",
    );
    const read = result.results.find((entry) => entry.member === "pressure");
    expect(read?.outcome).toMatchObject({ code: "DEADLINE_EXCEEDED", exitCode: 2 });
    expect(read?.observations.map((entry) => entry.value)).toEqual([3.25]);
    await Bun.sleep(10);
    expect(f.modbus.getMetrics().clients?.active).toBe(0);
  } finally {
    await f.close();
  }
});

test("Modbus accepts split TCP frames but refuses corrupted real responses instead of claiming evidence", async () => {
  const f = await factory();
  const port = f.modbus.port;
  if (!port) throw new Error("Missing Modbus fixture port");
  const sockets = new Set<Socket>();
  let corrupt = (frame: Buffer) => frame;
  const proxy = createServer((downstream) => {
    const upstream = createConnection({ host: "127.0.0.1", port });
    for (const socket of [upstream, downstream]) {
      sockets.add(socket);
      socket.on("close", () => {
        sockets.delete(socket);
        upstream.destroy();
        downstream.destroy();
      });
      socket.on("error", () => {
        upstream.destroy();
        downstream.destroy();
      });
    }
    downstream.pipe(upstream);
    let pending = Buffer.alloc(0);
    upstream.on("data", (data) => {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 6 && pending.length >= pending.readUInt16BE(4) + 6) {
        const length = pending.readUInt16BE(4) + 6;
        const frame = corrupt(Buffer.from(pending.subarray(0, length)));
        pending = pending.subarray(length);
        downstream.write(frame.subarray(0, 2));
        setTimeout(() => {
          if (!downstream.destroyed) downstream.write(frame.subarray(2));
        }, 5);
      }
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Missing proxy port");
  f.transformState((state) => ({
    ...state,
    availableAdapters: (state.availableAdapters ?? []).map((adapter) =>
      adapter.name === "modbus"
        ? { ...adapter, boundPort: address.port, endpoint: `modbus://127.0.0.1:${address.port}` }
        : adapter,
    ),
  }));
  try {
    const valid = await f.run({ protocol: "modbus", members: ["pressure"], samples: 2 });
    expect(valid.outcome.code).toBe("VERIFIED");
    expect(valid.results[0]?.observations.map((entry) => entry.value)).toEqual([3.25, 3.25]);
    for (const mutate of [
      (frame: Buffer) => {
        frame.writeUInt16BE(99, 0);
      },
      (frame: Buffer) => {
        frame.writeUInt16BE(1, 2);
      },
      (frame: Buffer) => {
        frame.writeUInt16BE(2, 4);
      },
      (frame: Buffer) => {
        frame[6] = 2;
      },
      (frame: Buffer) => {
        frame[7] = 4;
      },
      (frame: Buffer) => {
        frame[7] = 0x83;
      },
      (frame: Buffer) => {
        frame[8] = 2;
      },
    ]) {
      corrupt = (frame) => {
        mutate(frame);
        return frame;
      };
      const result = await f.run({ protocol: "modbus", members: ["pressure"], samples: 1 });
      expect(result.outcome).toMatchObject({ code: "INVALID_PROTOCOL_RESPONSE", exitCode: 2 });
      expect(result.results[0]?.observations).toEqual([]);
    }
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await f.close();
  }
});

test("the wall deadline includes authenticated discovery, not just protocol sampling", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      await Bun.sleep(150);
      return Response.json({});
    },
  });
  try {
    const started = Date.now();
    const result = await runProbe({
      protocol: "modbus",
      asset: "pump-001",
      members: ["pressure"],
      adminUrl: `http://127.0.0.1:${server.port}`,
      timeoutMs: 30,
    });
    expect(result.outcome).toMatchObject({ code: "DEADLINE_EXCEEDED", exitCode: 2 });
    expect(result.results).toEqual([]);
    expect(Date.now() - started).toBeLessThan(120);
  } finally {
    server.stop(true);
  }
});

test("run preserves request order with mixed coverage failures", async () => {
  const f = await factory();
  try {
    const result = await f.run({
      protocol: "modbus",
      members: ["pressure", "missing", "running"],
      samples: 1,
    });
    expect(result.results.map((entry) => entry.member)).toEqual(["pressure", "missing", "running"]);
    expect(result.results.map((entry) => entry.outcome.code)).toEqual([
      "VERIFIED",
      "MEMBER_NOT_FOUND",
      "VERIFIED",
    ]);
  } finally {
    await f.close();
  }
});

test("malformed pointer admin URL is actionable transport failure, not internal error", async () => {
  const home = await mkdtemp(join(tmpdir(), "miravo-probe-malformed-"));
  const pointer = {
    pid: process.pid,
    processId: "malformed-factory",
    hostname: hostname(),
    adminHost: "exa mple",
    adminPort: 8080,
    startedAt: new Date().toISOString(),
  };
  await Bun.write(join(home, "detached.json"), JSON.stringify(pointer));
  try {
    const result = await withEnvVar("MIRAVO_HOME", home, () =>
      runProbe({
        protocol: "modbus",
        asset: "pump-001",
        members: ["pressure"],
        timeoutMs: 400,
        intervalMs: 10,
      }),
    );
    expect(result.outcome).toMatchObject({ code: "CONNECTION_FAILED", exitCode: 2 });
    expect(result.outcome.exitCode).not.toBe(4);
    expect(result.outcome.fix).toBeDefined();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
