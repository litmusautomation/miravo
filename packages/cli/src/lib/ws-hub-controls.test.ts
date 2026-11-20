import { expect, test } from "bun:test";
import { createConnection } from "node:net";
import { createEngine } from "@miravo/core";
import { ModbusAdapter } from "@miravo/modbus";
import {
  EngineCommandSchema,
  type RuntimeSnapshot,
  type WSMessage,
  WSMessageSchema,
} from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetExitCode, runCliCommand, withEnvVar } from "../commands/cli-test-setup.ts";
import { ALL_CHANNELS, type WSClientData, WSHub } from "./ws-hub.ts";

test("two read-only views resync applied controls while paused, never rejected controls", async () => {
  const engine = createEngine({
    factoryName: "controls",
    seed: 1,
    tickIntervalMs: 60000,
    maxStepS: 60,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "pump" },
    parameters: { target: { type: "float", default: 5, min: 0, max: 10 } },
    members: {
      command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
      readback: { kind: "variable", data_type: "Boolean", access: "read", default: false },
    },
    methods: {
      Stop: { runtime: { type: "set-members", writes: [{ member: "command", value: false }] } },
      ResetFault: { runtime: { type: "clear-faults" } },
      Maintain: { runtime: { type: "reset-lifecycle" } },
    },
    lifecycle: {
      stages: [
        { name: "new", duration_hours: [1, 1], effects: {} },
        { name: "worn", duration_hours: [100, 100], effects: {} },
      ],
    },
    faults: [{ name: "jam", trigger: { rate_per_hour: 0 }, effects: { command: "false" } }],
  });
  engine.runtime.spawn("pump", 1, { startingHours: 2 });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "broken" },
    members: {
      reading: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: {
          type: "weighted-sum",
          bias: 0,
          min: null,
          max: null,
          terms: [{ weight: 1, input: { param: "missing" } }],
        },
      },
    },
  });
  engine.runtime.spawn("broken", 2);
  const hub = new WSHub({
    bus: engine.bus,
    snapshotSource: {
      getState: engine.getState,
      getMetrics: engine.getMetrics,
      getLoadedTemplates: engine.getLoadedTemplates,
      getAssetDetails: engine.getAssetDetails,
      getLines: () => engine.runtime.lines.summary(),
      getTimeMultiplier: () => engine.scheduler.getTimeMultiplier(),
    },
    validateSession: () => false,
  });
  const server = Bun.serve<WSClientData>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const path = new URL(request.url).pathname;
      if (path === `${ADMIN_API_PREFIX}/assets/pump-001`)
        return Response.json(engine.getAssetDetail("pump-001"));
      if (path === `${ADMIN_API_PREFIX}/commands`)
        return Response.json(await engine.execute(EngineCommandSchema.parse(await request.json())));
      return server.upgrade(request, { data: { channels: new Set(ALL_CHANNELS), viewToken: true } })
        ? undefined
        : new Response(null, { status: 400 });
    },
    websocket: {
      open: (ws) => hub.onOpen(ws),
      message: (ws, message) => hub.onMessage(ws, message),
      close: (ws) => hub.onClose(ws),
    },
  });
  const sockets: WebSocket[] = [];
  const adapter = new ModbusAdapter(engine.bus, engine);
  async function writeRegister(address: number, value: number): Promise<Buffer> {
    const request = Buffer.from([0, 1, 0, 0, 0, 6, 1, 6, 0, address, 0, value]);
    const port = adapter.port;
    if (!port) throw new Error("Modbus listener did not bind");
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port }, () => socket.write(request));
      socket.setTimeout(1000, () => socket.destroy(new Error("Modbus write timed out")));
      socket.on("error", reject);
      let response = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        response = Buffer.concat([response, chunk]);
        if (response.length >= 6 && response.length >= 6 + response.readUInt16BE(4)) {
          socket.destroy();
          resolve(response);
        }
      });
    });
  }
  async function cli(args: string[]) {
    const originalWrite = process.stdout.write;
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      resetExitCode();
      await withEnvVar("MIRAVO_ADMIN_PASSWORD", "controls-test", () =>
        runCliCommand([...args, "--json", "--admin-url", `http://127.0.0.1:${server.port}`]),
      );
      expect(process.exitCode).toBe(0);
    } finally {
      process.stdout.write = originalWrite;
      resetExitCode();
    }
  }
  async function connect() {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}`);
    sockets.push(socket);
    const messages: WSMessage[] = [];
    const first = Promise.withResolvers<RuntimeSnapshot>();
    socket.addEventListener("message", (event) => {
      const message = WSMessageSchema.parse(JSON.parse(String(event.data)));
      messages.push(message);
      if (message.type === "runtime:snapshot") first.resolve(message.snapshot);
    });
    socket.addEventListener("error", () => first.reject(new Error("WebSocket connection failed")));
    const snapshot = await first.promise;
    return { socket, messages, snapshot };
  }
  async function waitForResync(clients: Awaited<ReturnType<typeof connect>>[]) {
    const deadline = Date.now() + 1000;
    while (
      !clients.every((client) =>
        client.messages.some((message) => message.type === "runtime:resync-required"),
      )
    ) {
      if (Date.now() >= deadline) throw new Error("Applied control did not invalidate both views");
      await Bun.sleep(5);
    }
    for (const client of clients) {
      const resync = client.messages.find((message) => message.type === "runtime:resync-required");
      expect(
        resync?.type === "runtime:resync-required" && resync.revision > client.snapshot.revision,
      ).toBe(true);
      client.socket.close();
    }
    return Promise.all([connect(), connect()]);
  }
  try {
    await engine.start();
    expect((await engine.execute({ type: "pause" })).success).toBe(true);
    let clients = await Promise.all([connect(), connect()]);
    for (let tick = 0; tick < 5; tick++) engine.scheduler.tick();
    expect(engine.scheduler.isQuarantined("broken-001")).toBe(true);
    expect(engine.scheduler.isQuarantined("broken-002")).toBe(true);
    const errorsBeforeControls = engine.getMetrics().core.engineErrorsCount;
    expect(errorsBeforeControls).toBe(14);
    await adapter.start({ name: "modbus", enabled: true, port: 0, host: "127.0.0.1" });
    await adapter.onTick(engine.graph.snapshot());
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(
        client.snapshot.state.assets
          .filter((asset) => asset.isQuarantined)
          .map((asset) => asset.id),
      ).toEqual(["broken-001", "broken-002"]);
    await cli(["resume"]);
    clients = await waitForResync(clients);
    for (const client of clients) expect(client.snapshot.metrics.core.state).toBe("running");
    await cli(["pause"]);
    clients = await waitForResync(clients);
    for (const client of clients) expect(client.snapshot.metrics.core.state).toBe("paused");
    expect((await engine.execute({ type: "unquarantine", assetId: "broken-001" })).success).toBe(
      true,
    );
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(
        client.snapshot.state.assets.find((asset) => asset.id === "broken-001")?.isQuarantined,
      ).toBe(false);
    engine.scheduler.unquarantineAsset("broken-002");
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(
        client.snapshot.state.assets.find((asset) => asset.id === "broken-002")?.isQuarantined,
      ).toBe(false);
    await cli(["speed", "3"]);
    clients = await waitForResync(clients);
    for (const client of clients) expect(client.snapshot.state.config.timeMultiplier).toBe(3);
    engine.scheduler.setTimeMultiplier(2);
    clients = await waitForResync(clients);
    for (const client of clients) expect(client.snapshot.state.config.timeMultiplier).toBe(2);
    engine.scheduler.setPauseTarget(10000);
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(client.snapshot.metrics.core.pauseAtSimulationSeconds).toBe(10000);
    engine.scheduler.clearPauseTarget();
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(client.snapshot.metrics.core.pauseAtSimulationSeconds).toBeUndefined();
    await cli(["write", "pump-001", "command", "false"]);
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(
        client.snapshot.assetDetails[0]?.members.find((member) => member.name === "command")?.value,
      ).toBe(false);

    // A real Modbus FC06 client reaches the runtime without going through engine.execute.
    expect((await writeRegister(0, 1))[7]).toBe(6);
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(client.snapshot.assetDetails[0]?.members[0]?.value).toBe(true);
    expect(engine.invokeMethod("pump-001", "Stop").success).toBe(true);
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(client.snapshot.assetDetails[0]?.members[0]?.value).toBe(false);
    await cli(["set", "pump-001", "target", "8"]);
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(client.snapshot.assetDetails[0]?.parameters["target"]).toEqual({
        value: 8,
        type: "float",
        min: 0,
        max: 10,
        settable: true,
      });
    expect(
      (await engine.execute({ type: "triggerFault", assetId: "pump-001", fault: "jam" })).success,
    ).toBe(true);
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(client.snapshot.state.assets[0]?.activeFaults).toEqual(["jam"]);
    expect(
      (await engine.execute({ type: "clearFault", assetId: "pump-001", fault: "jam" })).success,
    ).toBe(true);
    clients = await waitForResync(clients);
    for (const client of clients) expect(client.snapshot.state.assets[0]?.activeFaults).toEqual([]);
    expect(
      (await engine.execute({ type: "triggerFault", assetId: "pump-001", fault: "jam" })).success,
    ).toBe(true);
    clients = await waitForResync(clients);
    await cli(["call", "pump-001", "ResetFault"]);
    clients = await waitForResync(clients);
    for (const client of clients) expect(client.snapshot.state.assets[0]?.activeFaults).toEqual([]);
    expect(
      (await engine.execute({ type: "triggerFault", assetId: "pump-001", fault: "jam" })).success,
    ).toBe(true);
    clients = await waitForResync(clients);
    for (const client of clients)
      expect(client.snapshot.state.assets[0]?.lifecycleStage).toBe("worn");
    await cli(["call", "pump-001", "Maintain"]);
    clients = await waitForResync(clients);
    for (const client of clients) {
      expect(client.snapshot.state.assets[0]?.lifecycleStage).toBe("new");
      expect(client.snapshot.state.assets[0]?.activeFaults).toEqual([]);
    }

    const ticks = engine.getMetrics().core.tickCount;
    engine.scheduler.setTimeMultiplier(2);
    engine.scheduler.unquarantineAsset("broken-002");
    engine.scheduler.clearPauseTarget();
    expect(() => engine.scheduler.setPauseTarget(0)).toThrow("Invalid pause target");
    expect(() => engine.scheduler.setTimeMultiplier(0)).toThrow("Invalid timeMultiplier");
    expect((await engine.execute({ type: "pause" })).success).toBe(false);
    expect(
      (await engine.execute({ type: "clearFault", assetId: "pump-001", fault: "jam" })).success,
    ).toBe(false);
    expect(
      (await engine.execute({ type: "invokeMethod", assetId: "pump-001", method: "missing" }))
        .success,
    ).toBe(false);
    expect((await engine.execute({ type: "setSpeed", multiplier: 0 })).success).toBe(false);
    expect((await engine.execute({ type: "unquarantine", assetId: "broken-001" })).success).toBe(
      false,
    );
    expect((await engine.execute({ type: "unquarantine", assetId: "missing" })).success).toBe(
      false,
    );
    expect(
      (
        await engine.execute({
          type: "setParameter",
          assetId: "pump-001",
          parameter: "target",
          value: 11,
        })
      ).success,
    ).toBe(false);
    expect((await writeRegister(1, 1)).subarray(7)).toEqual(Buffer.from([0x86, 2]));
    expect(engine.runtime.getAsset("pump-001")?.members.get("readback")?.value).toBe(false);
    for (const client of clients)
      client.socket.send(
        JSON.stringify({
          type: "command",
          command: { type: "setParameter", assetId: "pump-001", parameter: "target", value: 1 },
        }),
      );
    await Bun.sleep(30);
    for (const client of clients)
      expect(client.messages.filter((message) => message.type !== "runtime:snapshot")).toEqual([]);
    expect(engine.getAssetDetail("pump-001")?.parameters["target"]?.value).toBe(8);
    expect(engine.getMetrics().core.tickCount).toBe(ticks);
    expect(engine.getMetrics().core.engineErrorsCount).toBe(errorsBeforeControls);
    expect((await engine.execute({ type: "resetFactory" })).success).toBe(true);
    clients = await waitForResync(clients);
    for (const client of clients) {
      expect(client.snapshot.state.assets).toEqual([]);
      expect(client.snapshot.assetDetails).toEqual([]);
      expect(client.snapshot.templates).toEqual([]);
      expect(client.snapshot.metrics.core.state).toBe("paused");
    }
  } finally {
    for (const socket of sockets) socket.close();
    hub.close();
    server.stop(true);
    await adapter.stop();
    await engine.stop();
  }
}, 10000);
