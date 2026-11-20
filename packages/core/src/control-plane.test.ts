import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ControlPlane, ControlPlaneTransport } from "./control-plane.ts";
import { createControlPlane } from "./control-plane.ts";
import type { Engine } from "./engine.ts";
import { createEngine } from "./engine.ts";

interface MockTransport extends ControlPlaneTransport {
  readonly published: Array<{ topic: string; payload: string; retain: boolean }>;
}

const TEST_FACTORY_NAME = "test-environment";
const TOPIC_METRICS = "$miravo/test-environment/metrics";
const TOPIC_STATE = "$miravo/test-environment/state";

function createMockTransport(): MockTransport {
  const published: Array<{ topic: string; payload: string; retain: boolean }> = [];

  return {
    published,
    publish(topic: string, payload: string, retain = false): void {
      published.push({ topic, payload, retain });
    },
  };
}

function createTestEngine(): Engine {
  const engine = createEngine({
    factoryName: TEST_FACTORY_NAME,
    seed: 42,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "pump" },
    methods: {
      Stop: {
        runtime: {
          type: "set-members",
          writes: [{ member: "run_command", value: false }],
        },
        output_arguments: {
          accepted: { data_type: "Boolean" },
        },
      },
    },
    members: {
      run_command: {
        kind: "variable",
        data_type: "Boolean",
        access: "readwrite",
        default: true,
      },
      speed_setpoint: {
        kind: "variable",
        data_type: "Double",
        access: "readwrite",
        unit: "rpm",
        default: 1500,
      },
      rpm: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "rpm",
        generator: {
          type: "gate",
          enabled_member: "run_command",
          disabled_value: 0,
          input: { member: "speed_setpoint" },
        },
      },
    },
    faults: [
      {
        name: "cavitation",
        trigger: { rate_per_hour: 0 },
        effects: { rpm: { offset: -500 } },
      },
    ],
    lifecycle: {
      stages: [
        { name: "healthy", duration_hours: [1000, 5000], effects: {} },
        { name: "degraded", duration_hours: [500, 2000], effects: {} },
      ],
    },
  });
  return engine;
}

function tickN(engine: Engine, count: number): void {
  for (let i = 0; i < count; i++) {
    engine.scheduler.tick();
  }
}

describe("control-plane", () => {
  let engine: Engine;
  let transport: MockTransport;
  let controlPlane: ControlPlane;

  beforeEach(() => {
    engine = createTestEngine();
    transport = createMockTransport();
  });

  afterEach(async () => {
    controlPlane?.stop();
    await engine.stop();
  });

  function startIdleControlPlane(
    opts?: Partial<Parameters<typeof createControlPlane>[0]>,
    spawnCount = 1,
  ): ControlPlane {
    engine.runtime.spawn("pump", spawnCount);
    controlPlane = createControlPlane({
      factoryName: TEST_FACTORY_NAME,
      engine,
      transport,
      bus: engine.bus,
      ...opts,
    });
    controlPlane.start();
    return controlPlane;
  }

  function payloadOf(
    messages: ReadonlyArray<{ topic: string; payload: string; retain: boolean }>,
    index: number,
  ): string {
    const entry = messages[index];
    if (!entry) throw new Error(`Expected published message at index ${index}`);
    return entry.payload;
  }

  function assertStateSnapshot(payload: string, expectedAssets: number): void {
    const parsed = JSON.parse(payload);
    expect(parsed.factoryName).toBe(TEST_FACTORY_NAME);
    expect(parsed.models).toHaveLength(1);
    expect(parsed.models[0].name).toBe("pump");
    expect(parsed.assets).toHaveLength(expectedAssets);
  }

  function assertDirtyStatePublished(): void {
    tickN(engine, 1);
    const statePublishes = transport.published.filter((p) => p.topic === TOPIC_STATE);
    expect(statePublishes).toHaveLength(2);
  }

  describe("metrics publishing", () => {
    test("publishes initial metrics snapshot on start()", () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 100 });

      const metricsOnStart = transport.published.filter((p) => p.topic === TOPIC_METRICS);
      expect(metricsOnStart).toHaveLength(1);

      const parsed = JSON.parse(payloadOf(metricsOnStart, 0));
      expect(parsed.factoryName).toBe(TEST_FACTORY_NAME);
      expect(parsed.core.tickCount).toBe(0);
      expect(parsed.core.assetCount).toBe(1);
    });

    test("publishes metrics repeatedly at the configured interval", () => {
      startIdleControlPlane({ metricsIntervalTicks: 3, stateIntervalTicks: 100 });

      tickN(engine, 2);
      const metricsBeforeThreshold = transport.published.filter((p) => p.topic === TOPIC_METRICS);
      expect(metricsBeforeThreshold).toHaveLength(1); // initial only

      tickN(engine, 1);
      const metricsAtThreshold = transport.published.filter((p) => p.topic === TOPIC_METRICS);
      expect(metricsAtThreshold).toHaveLength(2); // initial + first interval

      const parsed = JSON.parse(payloadOf(metricsAtThreshold, 1));
      expect(parsed.factoryName).toBe(TEST_FACTORY_NAME);
      expect(parsed.core.tickCount).toBe(3);
      expect(parsed.core.assetCount).toBe(1);
      expect(parsed.fleet.modelBreakdown).toEqual([{ model: "pump", count: 1 }]);

      tickN(engine, 6);
      const metricsPublishes = transport.published.filter((p) => p.topic === TOPIC_METRICS);
      expect(metricsPublishes.map((p) => JSON.parse(p.payload).core.tickCount)).toEqual([
        0, 3, 6, 9,
      ]);
    });
  });

  describe("state publishing", () => {
    test("publishes initial state snapshot on start()", () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 100 });

      const stateOnStart = transport.published.filter((p) => p.topic === TOPIC_STATE);
      expect(stateOnStart).toHaveLength(1);
      assertStateSnapshot(payloadOf(stateOnStart, 0), 1);
    });

    test("publishes state repeatedly at the configured interval", () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 4 });

      tickN(engine, 3);
      const stateBefore = transport.published.filter((p) => p.topic === TOPIC_STATE);
      expect(stateBefore).toHaveLength(1); // initial only

      tickN(engine, 1);
      const stateAfter = transport.published.filter((p) => p.topic === TOPIC_STATE);
      expect(stateAfter).toHaveLength(2); // initial + first interval
      assertStateSnapshot(payloadOf(stateAfter, 1), 1);

      tickN(engine, 4);
      const repeated = transport.published.filter((p) => p.topic === TOPIC_STATE);
      expect(repeated).toHaveLength(3);
      assertStateSnapshot(payloadOf(repeated, 2), 1);
    });

    test("publishes state early when structural change occurs", async () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 100 });

      await engine.execute({ type: "spawn", model: "pump", count: 1 });

      assertDirtyStatePublished();
      const statePublishes = transport.published.filter((p) => p.topic === TOPIC_STATE);
      assertStateSnapshot(payloadOf(statePublishes, 1), 2);
    });

    test("marks state dirty on fault:triggered", () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 100 });

      engine.bus.emit("fault:triggered", {
        assetId: "pump-001",
        fault: "cavitation",
        effects: {},
      });

      assertDirtyStatePublished();
    });

    test("marks state dirty on fault:cleared", () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 100 });

      engine.bus.emit("fault:cleared", { assetId: "pump-001", fault: "cavitation" });

      assertDirtyStatePublished();
    });

    test("marks state dirty on lifecycle:changed", () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 100 });

      engine.bus.emit("lifecycle:changed", {
        assetId: "pump-001",
        from: "healthy",
        to: "degraded",
        operatingHours: 3000,
      });

      assertDirtyStatePublished();
    });

    test("marks state dirty on asset:removed", async () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 100 }, 2);

      await engine.execute({ type: "removeAsset", assetId: "pump-001" });

      assertDirtyStatePublished();
      const statePublishes = transport.published.filter((p) => p.topic === TOPIC_STATE);
      assertStateSnapshot(payloadOf(statePublishes, 1), 1);
    });
  });

  describe("stop", () => {
    test("stops publishing after stop() is called", () => {
      startIdleControlPlane({ metricsIntervalTicks: 3, stateIntervalTicks: 100 });

      tickN(engine, 3);
      const countBefore = transport.published.filter((p) => p.topic === TOPIC_METRICS).length;
      expect(countBefore).toBe(2); // 1 initial + 1 interval

      controlPlane.stop();

      const tombstones = transport.published.filter(
        (p) => p.topic === TOPIC_METRICS && p.payload === "",
      );
      expect(tombstones.length).toBe(1);

      tickN(engine, 6);
      const countAfter = transport.published.filter(
        (p) => p.topic === TOPIC_METRICS && p.payload !== "",
      ).length;
      expect(countAfter).toBe(2); // no new data publishes after stop
    });

    test("stop() is idempotent", () => {
      controlPlane = createControlPlane({
        factoryName: TEST_FACTORY_NAME,
        engine,
        transport,
        bus: engine.bus,
      });
      controlPlane.start();
      controlPlane.stop();
      controlPlane.stop();

      expect(transport.published.filter((p) => p.payload === "")).toEqual([
        { topic: TOPIC_METRICS, payload: "", retain: true },
        { topic: TOPIC_STATE, payload: "", retain: true },
      ]);
    });

    test("start() is idempotent", () => {
      controlPlane = createControlPlane({
        factoryName: TEST_FACTORY_NAME,
        engine,
        transport,
        bus: engine.bus,
        metricsIntervalTicks: 3,
        stateIntervalTicks: 100,
      });
      controlPlane.start();
      controlPlane.start(); // double start should not double-subscribe

      engine.runtime.spawn("pump", 1);
      tickN(engine, 3);

      const metricsPublishes = transport.published.filter((p) => p.topic === TOPIC_METRICS);
      expect(metricsPublishes).toHaveLength(2);
    });
  });

  describe("retain flag", () => {
    test("publishes metrics with retain: true", () => {
      startIdleControlPlane({ metricsIntervalTicks: 3, stateIntervalTicks: 100 });

      tickN(engine, 3);
      const metricsPublishes = transport.published.filter((p) => p.topic === TOPIC_METRICS);
      expect(metricsPublishes).toHaveLength(2); // 1 initial + 1 interval
      expect(metricsPublishes[0]?.retain).toBe(true);
      expect(metricsPublishes[1]?.retain).toBe(true);
    });

    test("publishes state with retain: true", () => {
      startIdleControlPlane({ metricsIntervalTicks: 100, stateIntervalTicks: 5 });

      tickN(engine, 5);
      const statePublishes = transport.published.filter((p) => p.topic === TOPIC_STATE);
      expect(statePublishes).toHaveLength(2); // 1 initial + 1 interval
      expect(statePublishes[0]?.retain).toBe(true);
      expect(statePublishes[1]?.retain).toBe(true);
    });
  });
});
