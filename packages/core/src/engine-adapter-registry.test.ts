import { beforeEach, describe, expect, test } from "bun:test";
import type {
  AdapterMetrics,
  AssetGraphSnapshot,
  ProtocolAdapter,
  ProtocolConfig,
} from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { Engine } from "./engine.ts";
import { createEngine } from "./engine.ts";
import { createPumpModel } from "./test-fixtures.ts";

function createTestEngine(): Engine {
  const engine = createEngine({
    factoryName: "test-adapters",
    seed: 42,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel(createPumpModel());
  engine.runtime.spawn("pump", 1);
  return engine;
}

function mockFactory(
  name: string,
  endpoint: string,
): {
  factory: (config: ProtocolConfig) => Promise<{ adapter: ProtocolAdapter; endpoint: string }>;
  getState: () => { started: boolean; stopped: boolean; config: ProtocolConfig | null };
} {
  const state = { started: false, stopped: false, config: null as ProtocolConfig | null };
  const factory = async (config: ProtocolConfig) => {
    state.started = true;
    state.config = config;
    const adapter: ProtocolAdapter = {
      name,
      async start() {},
      async stop() {
        state.stopped = true;
      },
      async onTick(_graph: AssetGraphSnapshot) {},
      getMetrics(): AdapterMetrics {
        return {
          connected: state.started && !state.stopped,
          messagesPublished: 0,
          messagesAttempted: 0,
          messagesFiltered: 0,
          errorsCount: 0,
          lastPublishMs: 0,
        };
      },
    };
    return { adapter, endpoint };
  };
  return { factory, getState: () => state };
}

function createDeferred() {
  let resolve = () => {};
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("engine adapter registry", () => {
  let engine: Engine;

  beforeEach(() => {
    engine = createTestEngine();
  });

  test("registerAvailableAdapter adds adapter to registry without starting it", () => {
    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    const available = engine.getAvailableAdapters();
    expect(available).toHaveLength(1);
    expect(available[0]?.name).toBe("test-proto");
    expect(available[0]?.enabled).toBe(false);
    expect(available[0]?.endpoint).toBeUndefined();
  });

  test("enableAdapter starts the adapter and marks it enabled", async () => {
    const { factory, getState } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    const result = await engine.enableAdapter("test-proto");
    expect(result.success).toBe(true);
    expect(result.command).toBe("enableAdapter");
    expect(result.message).toContain("enabled");
    expect(getState().started).toBe(true);

    const available = engine.getAvailableAdapters();
    expect(available[0]?.enabled).toBe(true);
    expect(available[0]?.endpoint).toBe("test://localhost:9999");
  });

  test("enableAdapter merges user config over defaults", async () => {
    const { factory, getState } = mockFactory("test-proto", "test://localhost:5555");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999, host: "0.0.0.0" });

    await engine.enableAdapter("test-proto", { port: 5555 });

    const config = getState().config as Record<string, unknown>;
    expect(config["port"]).toBe(5555);
    expect(config["host"]).toBe("0.0.0.0");
  });

  test("enableAdapter surfaces the adapter's own actionable fix when start fails", async () => {
    engine.registerAvailableAdapter(
      "test-proto",
      async () => {
        throw new MiravoError("Nodeset missing.", "Reinstall Miravo or start without --opcua.");
      },
      { port: 9999 },
    );

    const result = await engine.enableAdapter("test-proto");

    expect(result.success).toBe(false);
    expect(result.error).toBe("Reinstall Miravo or start without --opcua.");
  });

  test("enableAdapter fails for unknown adapter", async () => {
    const result = await engine.enableAdapter("nonexistent");
    expect(result.success).toBe(false);
    expect(result.message).toContain("not registered");
  });

  test("enableAdapter fails if already enabled", async () => {
    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    await engine.enableAdapter("test-proto");
    const result = await engine.enableAdapter("test-proto");
    expect(result.success).toBe(false);
    expect(result.message).toContain("already enabled");
  });

  test("disableAdapter stops the adapter and marks it disabled", async () => {
    const { factory, getState } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    await engine.enableAdapter("test-proto");
    const result = await engine.disableAdapter("test-proto");

    expect(result.success).toBe(true);
    expect(result.message).toContain("disabled");
    expect(getState().stopped).toBe(true);

    const available = engine.getAvailableAdapters();
    expect(available[0]?.enabled).toBe(false);
    expect(available[0]?.endpoint).toBeUndefined();
  });

  test("disableAdapter fails for unknown adapter", async () => {
    const result = await engine.disableAdapter("nonexistent");
    expect(result.success).toBe(false);
    expect(result.message).toContain("not registered");
  });

  test("disableAdapter fails if not enabled", async () => {
    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    const result = await engine.disableAdapter("test-proto");
    expect(result.success).toBe(false);
    expect(result.message).toContain("not currently enabled");
  });

  test("adapter can be re-enabled after being disabled", async () => {
    let enableCount = 0;
    engine.registerAvailableAdapter(
      "test-proto",
      async (config) => {
        enableCount++;
        const { factory } = mockFactory("test-proto", `test://localhost:${enableCount}`);
        return factory(config).then((r) => r);
      },
      { port: 9999 },
    );

    await engine.enableAdapter("test-proto");
    await engine.disableAdapter("test-proto");
    const result = await engine.enableAdapter("test-proto");

    expect(result.success).toBe(true);
    expect(enableCount).toBe(2);
    expect(engine.getAvailableAdapters()[0]?.enabled).toBe(true);
  });

  test("enableAdapter emits adapter:enabled event", async () => {
    const events: Array<{ name: string; endpoint: string }> = [];
    engine.bus.on("adapter:enabled", (evt) => events.push(evt));

    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    await engine.enableAdapter("test-proto");
    expect(events).toHaveLength(1);
    expect(events[0]?.name).toBe("test-proto");
    expect(events[0]?.endpoint).toBe("test://localhost:9999");
  });

  test("disableAdapter emits adapter:disabled event", async () => {
    const events: Array<{ name: string }> = [];
    engine.bus.on("adapter:disabled", (evt) => events.push(evt));

    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    await engine.enableAdapter("test-proto");
    await engine.disableAdapter("test-proto");
    expect(events).toHaveLength(1);
    expect(events[0]?.name).toBe("test-proto");
  });

  test("enableAdapter via execute() command", async () => {
    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    const result = await engine.execute({
      type: "enableAdapter",
      adapter: "test-proto",
    });
    expect(result.success).toBe(true);
    expect(engine.getAvailableAdapters()[0]?.enabled).toBe(true);
  });

  test("disableAdapter via execute() command", async () => {
    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    engine.registerAvailableAdapter("test-proto", factory, { port: 9999 });

    await engine.execute({ type: "enableAdapter", adapter: "test-proto" });
    const result = await engine.execute({ type: "disableAdapter", adapter: "test-proto" });
    expect(result.success).toBe(true);
    expect(engine.getAvailableAdapters()[0]?.enabled).toBe(false);
  });

  test("enableAdapter factory error returns failure with actionable message", async () => {
    engine.registerAvailableAdapter(
      "test-proto",
      async () => {
        throw new Error("EADDRINUSE: port 9999 already in use");
      },
      { port: 9999 },
    );

    const result = await engine.enableAdapter("test-proto");
    expect(result.success).toBe(false);
    expect(result.message).toContain("EADDRINUSE");
    expect(result.error).toContain("port is already in use");
  });

  test("enableAdapter rejects concurrent calls via pending flag", async () => {
    const gate = { resolve: null as (() => void) | null };
    engine.registerAvailableAdapter(
      "slow-proto",
      async (config) => {
        await new Promise<void>((resolve) => {
          gate.resolve = resolve;
        });
        const { factory } = mockFactory("slow-proto", "test://localhost:9999");
        return factory(config).then((r) => r);
      },
      { port: 9999 },
    );

    const firstEnable = engine.enableAdapter("slow-proto");

    const secondResult = await engine.enableAdapter("slow-proto");
    expect(secondResult.success).toBe(false);
    expect(secondResult.message).toContain("operation in progress");

    gate.resolve?.();
    const firstResult = await firstEnable;
    expect(firstResult.success).toBe(true);
  });

  test("getAvailableAdapters redacts sensitive config keys", () => {
    const { factory } = mockFactory("mqtt", "test://localhost:9999");
    engine.registerAvailableAdapter("mqtt", factory, {
      port: 9999,
      host: "localhost",
      username: "test-user",
      password: "REDACT_ME",
      token: "REDACT_ME_TOO",
    });

    const available = engine.getAvailableAdapters();
    const config = available[0]?.config ?? {};
    expect(config["port"]).toBe(9999);
    expect(config["host"]).toBe("localhost");
    expect(config["username"]).toBeUndefined();
    expect(config["password"]).toBeUndefined();
    expect(config["token"]).toBeUndefined();
  });

  test("getAvailableAdapters returns actual runtime config after enable with overrides", async () => {
    const { factory } = mockFactory("modbus", "test://localhost:5555");
    engine.registerAvailableAdapter("modbus", factory, { port: 9999, host: "0.0.0.0" });

    await engine.enableAdapter("modbus", { port: 5555 });

    const available = engine.getAvailableAdapters();
    expect(available[0]?.config["port"]).toBe(5555);
    expect(available[0]?.config["host"]).toBe("0.0.0.0");
  });

  test("disableAdapter reports warning when stop() fails", async () => {
    engine.registerAvailableAdapter(
      "fail-stop",
      async (config) => {
        const adapter: ProtocolAdapter = {
          name: "fail-stop",
          async start() {},
          async stop() {
            throw new Error("stop failed!");
          },
          async onTick() {},
          getMetrics: () => ({
            connected: true,
            messagesPublished: 0,
            messagesAttempted: 0,
            messagesFiltered: 0,
            errorsCount: 0,
            lastPublishMs: 0,
          }),
        };
        return {
          adapter,
          endpoint: `test://localhost:${(config as Record<string, unknown>)["port"]}`,
        };
      },
      { port: 9999 },
    );

    await engine.enableAdapter("fail-stop");
    const result = await engine.disableAdapter("fail-stop");

    expect(result.success).toBe(true);
    expect(result.message).toContain("warnings");
    expect(result.message).toContain("stop() failed");
    expect(result.data).toEqual({ stopWarning: true });

    expect(engine.getAvailableAdapters()[0]?.enabled).toBe(false);
  });

  test("beforeRun can enable adapters before engine:started fires", async () => {
    const events: string[] = [];
    let hookedEngine!: Engine;

    hookedEngine = createEngine({
      factoryName: "test-before-run",
      persistence: { enabled: false },
      beforeRun: async () => {
        const result = await hookedEngine.enableAdapter("test-proto");
        expect(result.success).toBe(true);
      },
    });
    hookedEngine.runtime.registerModel(createPumpModel());
    hookedEngine.runtime.spawn("pump", 1);

    const { factory } = mockFactory("test-proto", "test://localhost:9999");
    hookedEngine.registerAvailableAdapter("test-proto", factory, { port: 9999 });
    hookedEngine.bus.on("adapter:enabled", () => events.push("adapter:enabled"));
    hookedEngine.bus.on("engine:started", () => events.push("engine:started"));

    await hookedEngine.start();

    expect(events).toEqual(["adapter:enabled", "engine:started"]);
    await hookedEngine.stop();
  });

  test("beforeRun can start multiple adapters before awaiting the slowest enable", async () => {
    const events: string[] = [];
    const slowStartGate = createDeferred();
    let hookedEngine!: Engine;

    hookedEngine = createEngine({
      factoryName: "test-before-run-parallel",
      persistence: { enabled: false },
      beforeRun: async () => {
        const enableSlow = hookedEngine.enableAdapter("slow-proto");
        const enableFast = hookedEngine.enableAdapter("fast-proto");
        await Promise.resolve();
        events.push("beforeRun:yield");
        await Promise.all([enableSlow, enableFast]);
      },
    });
    hookedEngine.runtime.registerModel(createPumpModel());
    hookedEngine.runtime.spawn("pump", 1);

    hookedEngine.registerAvailableAdapter(
      "slow-proto",
      async () => {
        events.push("slow:start");
        await slowStartGate.promise;
        const adapter: ProtocolAdapter = {
          name: "slow-proto",
          async start() {},
          async stop() {},
          async onTick() {},
          getMetrics: () => ({
            connected: true,
            messagesPublished: 0,
            messagesAttempted: 0,
            messagesFiltered: 0,
            errorsCount: 0,
            lastPublishMs: 0,
          }),
        };
        events.push("slow:ready");
        return { adapter, endpoint: "test://slow" };
      },
      {},
    );
    hookedEngine.registerAvailableAdapter(
      "fast-proto",
      async () => {
        events.push("fast:start");
        const adapter: ProtocolAdapter = {
          name: "fast-proto",
          async start() {},
          async stop() {},
          async onTick() {},
          getMetrics: () => ({
            connected: true,
            messagesPublished: 0,
            messagesAttempted: 0,
            messagesFiltered: 0,
            errorsCount: 0,
            lastPublishMs: 0,
          }),
        };
        events.push("fast:ready");
        return { adapter, endpoint: "test://fast" };
      },
      {},
    );
    hookedEngine.bus.on("engine:started", () => events.push("engine:started"));

    const startPromise = hookedEngine.start();
    await Promise.resolve();
    await Promise.resolve();

    expect(events).toEqual(["slow:start", "fast:start", "fast:ready", "beforeRun:yield"]);

    slowStartGate.resolve();
    await startPromise;

    expect(events).toEqual([
      "slow:start",
      "fast:start",
      "fast:ready",
      "beforeRun:yield",
      "slow:ready",
      "engine:started",
    ]);
    await hookedEngine.stop();
  });
});
