import { afterEach, describe, expect, test } from "bun:test";
import { createConnection, createServer } from "node:net";
import { ModbusAdapter } from "../adapter.ts";
import {
  createMockEngine,
  createTestBus,
  createTestConfig,
  createTestSnapshot,
} from "../test-helpers.ts";

let activeAdapter: ModbusAdapter | null = null;
let activeSockets: Array<{ destroyed: boolean; destroy(): void }> = [];

afterEach(async () => {
  for (const s of activeSockets) {
    if (!s.destroyed) s.destroy();
  }
  activeSockets = [];
  if (activeAdapter) {
    await activeAdapter.stop();
    activeAdapter = null;
  }
});

async function startAdapter(
  bus?: ReturnType<typeof createTestBus>,
  engine?: ReturnType<typeof createMockEngine>,
) {
  const b = bus ?? createTestBus();
  const e = engine ?? createMockEngine();
  const adapter = new ModbusAdapter(b.bus, e.engine);
  await adapter.start(createTestConfig());
  activeAdapter = adapter;
  return { adapter, bus: b, engine: e };
}

async function getAvailablePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close(() => reject(new Error("Failed to resolve probe port.")));
        return;
      }
      const { port } = address;
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });
}

describe("ModbusAdapter lifecycle", () => {
  test("name property returns 'modbus'", () => {
    const adapter = new ModbusAdapter();
    expect(adapter.name).toBe("modbus");
  });

  test("metrics before start return safe defaults", () => {
    const adapter = new ModbusAdapter();
    const metrics = adapter.getMetrics();
    expect(metrics.connected).toBe(false);
    expect(metrics.messagesPublished).toBe(0);
    expect(metrics.messagesAttempted).toBe(0);
    expect(metrics.errorsCount).toBe(0);
  });

  test("onTick is a no-op when stopped", async () => {
    const adapter = new ModbusAdapter();
    const snapshot = createTestSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float", value: 1500 }] },
    ]);
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesPublished).toBe(0);
  });

  test("start rejects when already running", async () => {
    const { adapter } = await startAdapter();
    await expect(adapter.start(createTestConfig())).rejects.toThrow("currently running");
  });

  test("double stop is idempotent", async () => {
    const { adapter } = await startAdapter();
    await adapter.stop();
    activeAdapter = null;
    await adapter.stop();
  });

  test("connected is true while running", async () => {
    const { adapter } = await startAdapter();
    expect(adapter.getMetrics().connected).toBe(true);
    await adapter.stop();
    activeAdapter = null;
    expect(adapter.getMetrics().connected).toBe(false);
  });

  test("failed startup rolls back cleanly (port conflict)", async () => {
    const occupiedPort = await getAvailablePort();

    const bus1 = createTestBus();
    const adapter1 = new ModbusAdapter(bus1.bus);
    await adapter1.start(createTestConfig({ port: occupiedPort }));

    const bus2 = createTestBus();
    const adapter2 = new ModbusAdapter(bus2.bus);
    await expect(adapter2.start(createTestConfig({ port: occupiedPort }))).rejects.toThrow(
      "EADDRINUSE",
    );

    expect(adapter2.getMetrics().connected).toBe(false);
    expect(bus2.errors.length).toBeGreaterThan(0);
    expect(bus2.errors[0]?.context).toBe("modbus:start");

    await adapter1.stop();
  });
});

describe("ModbusAdapter register reads (FC 03)", () => {
  test("messagesPublished increments on each tick", async () => {
    const { adapter } = await startAdapter();
    const snapshot = createTestSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float", value: 1500 }] },
    ]);

    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesPublished).toBe(1);

    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesPublished).toBe(1);
    expect(adapter.getMetrics().messagesFiltered).toBeGreaterThan(0);

    const snapshot2 = createTestSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float", value: 1600 }] },
    ]);
    await adapter.onTick(snapshot2);
    expect(adapter.getMetrics().messagesPublished).toBe(2);
  });
});

async function readRegisters(port: number, address: number, count: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    activeSockets.push(socket);
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error("Modbus read timed out."));
    });
    socket.on("error", reject);
    socket.on("connect", () => {
      const request = Buffer.from([0, 1, 0, 0, 0, 6, 1, 3, 0, 0, 0, 0]);
      request.writeUInt16BE(address, 8);
      request.writeUInt16BE(count, 10);
      socket.write(request);
    });
    let response = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (response.length < 9 + count * 2) return;
      socket.destroy();
      resolve(Array.from({ length: count }, (_, i) => response.readUInt16BE(9 + i * 2)));
    });
  });
}

describe("ModbusAdapter register map updates", () => {
  test("stable blocks survive spawning/removal; gaps read zero and re-added assets append until restart", async () => {
    const port = await getAvailablePort();
    const adapter = new ModbusAdapter();
    activeAdapter = adapter;
    await adapter.start(createTestConfig({ port }));
    const tank = {
      id: "tank",
      members: [{ name: "level", dataType: "UInt16" as const, value: 75 }],
    };
    const pump = {
      id: "pump",
      members: [{ name: "rpm", dataType: "UInt16" as const, value: 1500 }],
    };
    const added = {
      id: "aaa",
      members: [{ name: "value", dataType: "UInt16" as const, value: 9 }],
    };
    await adapter.onTick(createTestSnapshot([tank, pump]));
    expect(await readRegisters(port, 0, 17)).toEqual([75, ...Array<number>(15).fill(0), 1500]);
    await adapter.onTick(createTestSnapshot([tank, pump, added]));
    expect(await readRegisters(port, 16, 17)).toEqual([1500, ...Array<number>(15).fill(0), 9]);
    await adapter.onTick(createTestSnapshot([pump, added]));
    expect(await readRegisters(port, 0, 17)).toEqual([...Array<number>(16).fill(0), 1500]);
    await adapter.onTick(createTestSnapshot([pump, added, tank]));
    expect(await readRegisters(port, 48, 1)).toEqual([75]);
    expect(await readRegisters(port, 0, 1)).toEqual([0]);
    expect(adapter.introspect()["registers"]).toEqual([
      expect.objectContaining({ asset: "pump", address: 16 }),
      expect.objectContaining({ asset: "aaa", address: 32 }),
      expect.objectContaining({ asset: "tank", address: 48 }),
    ]);
    await adapter.onTick(createTestSnapshot([]));
    expect(await readRegisters(port, 16, 33)).toEqual(Array<number>(33).fill(0));
    await adapter.onTick(createTestSnapshot([tank]));
    expect(await readRegisters(port, 64, 1)).toEqual([75]);
    await adapter.stop();
    await adapter.start(createTestConfig({ port }));
    await adapter.onTick(createTestSnapshot([tank, pump]));
    expect(await readRegisters(port, 0, 17)).toEqual([75, ...Array<number>(15).fill(0), 1500]);
  });
});

describe("ModbusAdapter string sensors", () => {
  test("string sensors are skipped and counted as filtered", async () => {
    const bus = createTestBus();
    const { adapter } = await startAdapter(bus);

    const snapshot = createTestSnapshot([
      {
        id: "pump-001",
        members: [
          { name: "label", dataType: "String", value: "Pump A" },
          { name: "rpm", dataType: "Float", value: 1500 },
        ],
      },
    ]);
    await adapter.onTick(snapshot);

    const metrics = adapter.getMetrics();
    expect(metrics.messagesPublished).toBe(1);
    expect(metrics.messagesFiltered).toBe(1);
    expect(bus.warnings).toHaveLength(0);
    expect(bus.debugs.length).toBeGreaterThan(0);
    expect(bus.debugs[0]?.context).toBe("modbus:register-map");
    expect(bus.debugs[0]?.message).toContain("Modbus does not support string values");
  });
});

describe("ModbusAdapter edge cases", () => {
  test("empty asset graph: server starts, no registers written", async () => {
    const { adapter } = await startAdapter();
    const snapshot = createTestSnapshot([]);
    await adapter.onTick(snapshot);

    const metrics = adapter.getMetrics();
    expect(metrics.connected).toBe(true);
    expect(metrics.messagesPublished).toBe(0);
    expect(metrics.messagesAttempted).toBe(0);
  });

  test("coalescing: rapid ticks use latest snapshot", async () => {
    const { adapter } = await startAdapter();

    const snapshot1 = createTestSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float", value: 1000 }] },
    ]);
    const snapshot2 = createTestSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float", value: 2000 }] },
    ]);

    const p1 = adapter.onTick(snapshot1);
    const p2 = adapter.onTick(snapshot2);
    await Promise.all([p1, p2]);

    expect(adapter.getMetrics().messagesPublished).toBeGreaterThanOrEqual(1);
  });
});

async function rawRequest(
  port: number,
  functionCode: number,
  data: Buffer,
  unitId = 1,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    activeSockets.push(socket);
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error(`No response to function code 0x${functionCode.toString(16)}.`));
    });
    socket.on("error", reject);
    socket.on("connect", () => {
      const header = Buffer.alloc(8);
      header.writeUInt16BE(7, 0);
      header.writeUInt16BE(data.length + 2, 4);
      header.writeUInt8(unitId, 6);
      header.writeUInt8(functionCode, 7);
      socket.write(Buffer.concat([header, data]));
    });
    let response = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (response.length < 6 || response.length < 6 + response.readUInt16BE(4)) return;
      socket.destroy();
      resolve(response);
    });
  });
}

const words = (...values: number[]): Buffer => {
  const buf = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => {
    buf.writeUInt16BE(v, i * 2);
  });
  return buf;
};

const exceptionOf = (response: Buffer): number | undefined =>
  (response.readUInt8(7) & 0x80) !== 0 ? response.readUInt8(8) : undefined;

describe("ModbusAdapter protocol compliance", () => {
  async function startMapped(engine = createMockEngine(), bus?: ReturnType<typeof createTestBus>) {
    const port = await getAvailablePort();
    const adapter = new ModbusAdapter(bus?.bus, engine.engine);
    activeAdapter = adapter;
    await adapter.start(createTestConfig({ port }));
    await adapter.onTick(
      createTestSnapshot([
        {
          id: "pump",
          members: [
            { name: "setpoint", dataType: "UInt16", value: 10, access: "readwrite" },
            { name: "level", dataType: "UInt16", value: 75 },
            { name: "target", dataType: "Float", value: 1.5, access: "readwrite" },
          ],
        },
      ]),
    );
    return { port, adapter, engine };
  }

  test.each([
    [0x01, "read coils"],
    [0x02, "read discrete inputs"],
    [0x05, "write single coil"],
    [0x0f, "write multiple coils"],
    [0x08, "diagnostics"],
    [0x2b, "device identification"],
    [0x63, "unknown function"],
  ])("FC 0x%x (%s) returns exception 01 Illegal Function", async (fc) => {
    const { port } = await startMapped();
    const response = await rawRequest(port, fc, words(0, 1));
    expect(response.readUInt8(7)).toBe(fc | 0x80);
    expect(exceptionOf(response)).toBe(0x01);
  });

  test.each([3, 4])("FC%d past the allocated map returns exception 02", async (fc) => {
    const { port } = await startMapped();
    expect(exceptionOf(await rawRequest(port, fc, words(60000, 10)))).toBe(0x02);
    expect(exceptionOf(await rawRequest(port, fc, words(65535, 2)))).toBe(0x02);
    expect(exceptionOf(await rawRequest(port, fc, words(15, 2)))).toBe(0x02);
    expect(exceptionOf(await rawRequest(port, fc, words(16, 1)))).toBe(0x02);
  });

  test.each([3, 4])("FC%d serves the whole allocated block, padding included", async (fc) => {
    const { port } = await startMapped();
    const response = await rawRequest(port, fc, words(0, 16));
    expect(exceptionOf(response)).toBeUndefined();
    expect(response.readUInt8(8)).toBe(32);
    expect(response.readUInt16BE(9)).toBe(10);
    expect(response.readUInt16BE(11)).toBe(75);
    expect(response.readFloatBE(13)).toBe(1.5);
    expect(response.readUInt16BE(9 + 15 * 2)).toBe(0);
  });

  test("reads before the first tick map nothing and return exception 02", async () => {
    const port = await getAvailablePort();
    const adapter = new ModbusAdapter();
    activeAdapter = adapter;
    await adapter.start(createTestConfig({ port }));
    expect(exceptionOf(await rawRequest(port, 3, words(0, 1)))).toBe(0x02);
  });

  test.each([3, 4])("FC%d quantity 0 or above 125 returns exception 03", async (fc) => {
    const { port } = await startMapped();
    expect(exceptionOf(await rawRequest(port, fc, words(0, 0)))).toBe(0x03);
    expect(exceptionOf(await rawRequest(port, fc, words(0, 126)))).toBe(0x03);
  });

  test("FC16 quantity 0, above 123 or with a wrong byte count returns exception 03", async () => {
    const { port, engine } = await startMapped();
    expect(
      exceptionOf(await rawRequest(port, 16, Buffer.concat([words(0, 0), Buffer.from([0])]))),
    ).toBe(0x03);
    const tooMany = Buffer.concat([words(0, 124), Buffer.from([8]), Buffer.alloc(8)]);
    expect(exceptionOf(await rawRequest(port, 16, tooMany))).toBe(0x03);
    const badCount = Buffer.concat([words(0, 1), Buffer.from([4]), words(5)]);
    expect(exceptionOf(await rawRequest(port, 16, badCount))).toBe(0x03);
    expect(engine.calls).toHaveLength(0);
  });

  test("FC06 to a writable register is acked, echoed and forwarded to the engine", async () => {
    const { port, engine } = await startMapped();
    const response = await rawRequest(port, 6, words(0, 42));
    expect(exceptionOf(response)).toBeUndefined();
    expect(response.subarray(8)).toEqual(words(0, 42));
    expect(engine.calls).toEqual([{ assetId: "pump", memberName: "setpoint", value: 42 }]);
    expect((await rawRequest(port, 3, words(0, 1))).readUInt16BE(9)).toBe(42);
  });

  test("writes to read-only, padding and unallocated registers return exception 02", async () => {
    const { port, engine } = await startMapped();
    expect(exceptionOf(await rawRequest(port, 6, words(1, 5)))).toBe(0x02);
    expect(exceptionOf(await rawRequest(port, 6, words(10, 5)))).toBe(0x02);
    expect(exceptionOf(await rawRequest(port, 6, words(60000, 5)))).toBe(0x02);
    expect(exceptionOf(await rawRequest(port, 6, words(2, 5)))).toBe(0x02);
    const multi = Buffer.concat([words(0, 2), Buffer.from([4]), words(9, 8)]);
    expect(exceptionOf(await rawRequest(port, 16, multi))).toBe(0x02);
    expect(engine.calls).toHaveLength(0);
    expect((await rawRequest(port, 3, words(0, 2))).subarray(9)).toEqual(words(10, 75));
  });

  test("FC16 float write is decoded big-endian (AB CD) and forwarded", async () => {
    const { port, engine } = await startMapped();
    const value = Buffer.alloc(4);
    value.writeFloatBE(3.25);
    const request = Buffer.concat([words(2, 2), Buffer.from([4]), value]);
    const response = await rawRequest(port, 16, request);
    expect(exceptionOf(response)).toBeUndefined();
    expect(response.subarray(8)).toEqual(words(2, 2));
    expect(engine.calls).toEqual([{ assetId: "pump", memberName: "target", value: 3.25 }]);
  });

  test("a value the engine rejects returns exception 03 and leaves the registers untouched", async () => {
    const engine = createMockEngine((_assetId, _member, value) =>
      typeof value === "number" && value > 100
        ? { success: false, reason: "out-of-range", message: "too big", fix: "use <= 100" }
        : { success: true },
    );
    const { port } = await startMapped(engine);
    expect(exceptionOf(await rawRequest(port, 6, words(0, 500)))).toBe(0x03);
    expect((await rawRequest(port, 3, words(0, 1))).readUInt16BE(9)).toBe(10);
  });

  test("rejected writes are counted and warned once, never reported as adapter or engine errors", async () => {
    const engine = createMockEngine(() => ({
      success: false,
      reason: "out-of-range",
      message: "too big",
      fix: "use <= 100",
    }));
    const bus = createTestBus();
    const { port, adapter } = await startMapped(engine, bus);

    for (let i = 0; i < 50; i++) {
      expect(exceptionOf(await rawRequest(port, 6, words(0, 500)))).toBe(0x03);
    }
    expect(exceptionOf(await rawRequest(port, 6, words(1, 5)))).toBe(0x02);

    const metrics = adapter.getMetrics();
    expect(metrics.rejectedWrites).toBe(51);
    expect(metrics.errorsCount).toBe(0);
    expect(bus.errors).toHaveLength(0);
    expect(bus.warnings.map((w) => w.message)).toEqual([
      "Modbus: rejected write to pump.setpoint: too big use <= 100",
      "Modbus: rejected write to register 1: register is unmapped, read-only, or only partly covered by the request.",
    ]);
  });

  test("a NaN float write returns exception 03", async () => {
    const engine = createMockEngine((_assetId, _member, value) =>
      typeof value === "number" && !Number.isFinite(value)
        ? { success: false, reason: "type-mismatch", message: "not finite", fix: "send a number" }
        : { success: true },
    );
    const { port } = await startMapped(engine);
    const nan = Buffer.alloc(4);
    nan.writeFloatBE(Number.NaN);
    const request = Buffer.concat([words(2, 2), Buffer.from([4]), nan]);
    expect(exceptionOf(await rawRequest(port, 16, request))).toBe(0x03);
  });

  test("any unit id is accepted and echoed", async () => {
    const { port } = await startMapped();
    for (const unitId of [0, 1, 17, 255]) {
      const response = await rawRequest(port, 3, words(0, 1), unitId);
      expect(response.readUInt8(6)).toBe(unitId);
      expect(exceptionOf(response)).toBeUndefined();
    }
  });
});

describe("ModbusAdapter client metrics", () => {
  async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("Condition not met in time.");
      await Bun.sleep(10);
    }
  }

  async function openClient(port: number) {
    const socket = createConnection({ port, host: "127.0.0.1" });
    activeSockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.once("connect", resolve);
    });
    return {
      socket,
      request(functionCode: number, data: Buffer): Promise<Buffer> {
        return new Promise((resolve) => {
          socket.once("data", resolve);
          const header = Buffer.alloc(8);
          header.writeUInt16BE(data.length + 2, 4);
          header.writeUInt8(1, 6);
          header.writeUInt8(functionCode, 7);
          socket.write(Buffer.concat([header, data]));
        });
      },
    };
  }

  test("counts open connections and served reads/writes, drops on disconnect", async () => {
    const port = await getAvailablePort();
    const adapter = new ModbusAdapter(createTestBus().bus, createMockEngine().engine);
    activeAdapter = adapter;
    await adapter.start(createTestConfig({ port }));
    await adapter.onTick(
      createTestSnapshot([
        {
          id: "pump",
          members: [{ name: "setpoint", dataType: "UInt16", value: 10, access: "readwrite" }],
        },
      ]),
    );
    expect(adapter.getMetrics().clients).toEqual({ active: 0, reads: 0, writes: 0 });

    const a = await openClient(port);
    const b = await openClient(port);
    await a.request(0x03, words(0, 1));
    await a.request(0x03, words(0, 1));
    await b.request(0x06, words(0, 42));
    expect(exceptionOf(await b.request(0x03, words(60000, 1)))).toBe(0x02);

    expect(adapter.getMetrics().clients).toEqual({ active: 2, reads: 2, writes: 1 });

    a.socket.destroy();
    await waitFor(() => adapter.getMetrics().clients?.active === 1);
    b.socket.destroy();
    await waitFor(() => adapter.getMetrics().clients?.active === 0);
    expect(adapter.getMetrics().clients).toEqual({ active: 0, reads: 2, writes: 1 });
  });
});
