import { describe, expect, test } from "bun:test";
import type { AssetGraphSnapshot } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { createEngine } from "./engine.ts";
import { createPumpModel, createTestEngine } from "./test-fixtures.ts";

function createDeferred() {
  let resolve = () => {};
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("createEngine", () => {
  test("full integration: 100 ticks with seed=42 produce deterministic results", () => {
    const engine1 = createTestEngine({ pumpCount: 3 });

    const snapshots1: AssetGraphSnapshot[] = [];
    engine1.bus.on("tick:complete", (evt) => snapshots1.push(evt.graph));

    for (let i = 0; i < 100; i++) {
      engine1.scheduler.tick();
    }

    const engine2 = createTestEngine({ pumpCount: 3 });

    const snapshots2: AssetGraphSnapshot[] = [];
    engine2.bus.on("tick:complete", (evt) => snapshots2.push(evt.graph));

    for (let i = 0; i < 100; i++) {
      engine2.scheduler.tick();
    }

    expect(snapshots1.length).toBe(100);
    expect(snapshots2.length).toBe(100);

    for (let i = 0; i < 100; i++) {
      const s1 = snapshots1[i];
      const s2 = snapshots2[i];
      if (!s1 || !s2) {
        throw new Error(`Missing snapshot at index ${i}`);
      }

      expect(s1.assets.size).toBe(s2.assets.size);

      for (const [nodeId, node1] of s1.assets) {
        const node2 = s2.assets.get(nodeId);
        expect(node2).toBeDefined();
        if (node2) {
          for (const [memberName, val1] of node1.members) {
            const val2 = node2.members.get(memberName);
            expect(val2).toBeDefined();
            if (val2) {
              expect(val1.value).toBe(val2.value);
              expect(val1.quality).toBe(val2.quality);
            }
          }
        }
      }
    }
  });

  test("different seed produces different results", () => {
    const engine1 = createTestEngine();
    const engine2 = createTestEngine({ seed: 99 });

    for (let i = 0; i < 10; i++) {
      engine1.scheduler.tick();
      engine2.scheduler.tick();
    }

    const v1 = engine1.graph.getNode("pump-001")?.members.get("vibration")?.value;
    const v2 = engine2.graph.getNode("pump-001")?.members.get("vibration")?.value;
    expect(v1).not.toBe(v2);
  });

  test("stop() clears all event bus listeners", async () => {
    const engine = createTestEngine();

    let tickCount = 0;
    engine.bus.on("tick:complete", () => tickCount++);
    await engine.start();
    engine.scheduler.tick();
    expect(tickCount).toBe(1);

    await engine.stop();

    engine.scheduler.tick();
    expect(tickCount).toBe(1);
  });

  test("multiple assets have independent member values", () => {
    const engine = createTestEngine({ pumpCount: 3 });

    for (let i = 0; i < 5; i++) {
      engine.scheduler.tick();
    }

    const v1 = engine.graph.getNode("pump-001")?.members.get("vibration")?.value;
    const v2 = engine.graph.getNode("pump-002")?.members.get("vibration")?.value;
    const v3 = engine.graph.getNode("pump-003")?.members.get("vibration")?.value;

    expect(typeof v1).toBe("number");
    expect(typeof v2).toBe("number");
    expect(typeof v3).toBe("number");

    const values = new Set([v1, v2, v3]);
    expect(values.size).toBe(3);
  });

  test("start() and stop() control scheduler state", async () => {
    const engine = createTestEngine({ tickIntervalMs: 1000 });

    await engine.start();
    for (let i = 0; i < 3; i++) {
      engine.scheduler.tick();
    }

    const ticksBeforeStop = engine.scheduler.getTickCount();
    expect(ticksBeforeStop).toBe(3);
    expect(engine.scheduler.isRunning()).toBe(true);

    await engine.stop();

    const ticksAtStop = engine.scheduler.getTickCount();

    expect(engine.scheduler.isRunning()).toBe(false);
    expect(engine.scheduler.getTickCount()).toBe(ticksAtStop);
  });

  test("runtime mutation while ticking removes old paths and accepts new assets", async () => {
    const engine = createTestEngine({ tickIntervalMs: 1000, pumpCount: 2 });

    let engineErrors = 0;
    engine.bus.on("engine:error", () => {
      engineErrors++;
    });

    await engine.start();
    engine.scheduler.tick();

    engine.runtime.remove("pump-001");
    const spawned = engine.runtime.spawn("pump", 1);
    const newId = spawned[0]?.id;
    expect(newId).toBe("pump-003");

    engine.scheduler.tick();
    await engine.stop();

    expect(engineErrors).toBe(0);
    expect(engine.runtime.getAsset("pump-001")).toBeUndefined();
    expect(engine.graph.hasNode("pump-001")).toBe(false);
    expect(engine.graph.getNode("pump-003")?.members.get("rpm")).toBeDefined();
  });

  test("scale: 100 assets x 10 sensors remains stable across 20 ticks", () => {
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });
    const members: NonNullable<Parameters<typeof createPumpModel>[0]>["members"] = {};
    for (let idx = 0; idx < 10; idx++) {
      members[`metric_${idx + 1}`] = {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "count",
        generator: { type: "noise", center: idx * 10, stddev: 0.1 },
      };
    }

    engine.runtime.registerModel(createPumpModel({ members }));
    engine.runtime.spawn("pump", 100);

    for (let i = 0; i < 20; i++) {
      engine.scheduler.tick();
      let totalMembers = 0;
      for (const [, node] of engine.graph.getNodes()) {
        totalMembers += node.members.size;
      }
      expect(totalMembers).toBe(1000);
    }

    expect(engine.scheduler.getTickCount()).toBe(20);
    expect(engine.runtime.getAssetCount()).toBe(100);
  });

  test("getMetrics() returns core counters and adapter metrics snapshot", () => {
    const engine = createTestEngine();

    let ticksSeen = 0;
    engine.registerAdapter({
      name: "stub",
      start: async () => {},
      stop: async () => {},
      onTick: async () => {
        ticksSeen++;
      },
      getMetrics: () => ({
        connected: true,
        messagesPublished: ticksSeen,
        messagesAttempted: ticksSeen,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 1,
      }),
    });

    engine.scheduler.tick();

    const metrics = engine.getMetrics();
    expect(metrics.factoryName).toBe("test-sim");
    expect(metrics.core.state).toBe("idle");
    expect(metrics.core.tickCount).toBe(1);
    expect(metrics.core.simulationTimeSeconds).toBe(1);
    expect(metrics.core.assetCount).toBe(1);
    expect(metrics.core.memberValueCount).toBe(3);
    expect(metrics.core.quarantinedAssetCount).toBe(0);
    expect(metrics.core.engineErrorsCount).toBe(0);
    expect(metrics.core.tickOverrunsCount).toBe(0);
    expect(metrics.core.circuitBreakerTripsCount).toBe(0);
    expect(metrics.core.uptimeMs).toBe(0);
    expect(metrics.core.actualTicksPerSecond).toBe(0);

    expect(metrics.fleet.modelBreakdown).toEqual([{ model: "pump", count: 1 }]);

    expect(metrics.fleet.lifecycleBreakdown).toHaveProperty("new");
    expect(metrics.fleet.activeFaultCount).toBe(0);
    expect(metrics.fleet.faultBreakdown).toEqual([]);

    expect(metrics.adapters).toHaveLength(1);
    expect(metrics.adapters[0]?.name).toBe("stub");
    expect(metrics.adapters[0]?.metrics.messagesPublished).toBe(1);
  });

  test("start() on already-running engine emits error, does not double-start", async () => {
    const engine = createTestEngine();

    const errors: string[] = [];
    engine.bus.on("engine:error", (evt) => errors.push(evt.context));

    await engine.start();
    await engine.start();

    expect(errors).toContain("engine:start");
    expect(engine.getMetrics().core.state).toBe("running");
  });

  async function createStartedEngineForLifecycleTest() {
    const engine = createTestEngine();
    await engine.start();
    return engine;
  }

  test("stop() is idempotent — second call does not throw", async () => {
    const engine = await createStartedEngineForLifecycleTest();
    await engine.stop();
    await expect(engine.stop()).resolves.toBeUndefined();
  });

  test("stop() works before engine.start() — cleans up registered adapters", async () => {
    const engine = createTestEngine();
    const stopCalls: string[] = [];
    const mockAdapter = {
      name: "test",
      start: async () => {},
      stop: async () => {
        stopCalls.push("stopped");
      },
      onTick: async () => {},
      getMetrics: () => ({
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
        connected: true,
        health: undefined,
      }),
    };
    engine.registerAdapter(mockAdapter);
    await engine.stop("boot error");
    expect(stopCalls).toEqual(["stopped"]);
  });

  test("stop() enforces per-adapter timeout — slow adapter does not block others", async () => {
    const engine = createTestEngine();
    const stopCalls: string[] = [];
    const slowAdapter = {
      name: "slow",
      start: async () => {},
      stop: () => new Promise<void>(() => {}),
      onTick: async () => {},
      getMetrics: () => ({
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
        connected: true,
        health: undefined,
      }),
    };
    const fastAdapter = {
      name: "fast",
      start: async () => {},
      stop: async () => {
        stopCalls.push("fast-stopped");
      },
      onTick: async () => {},
      getMetrics: () => ({
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
        connected: true,
        health: undefined,
      }),
    };
    engine.registerAdapter(slowAdapter);
    engine.registerAdapter(fastAdapter);
    await engine.start();

    const errors: string[] = [];
    engine.bus.on("engine:error", (evt) => errors.push(evt.context));

    await engine.stop("test");
    expect(stopCalls).toEqual(["fast-stopped"]);
    expect(errors).toContain("adapter:stop:slow");
  }, 15_000);

  test("stop() starts draining all adapters before awaiting the slowest one", async () => {
    const engine = createTestEngine();
    const slowStopGate = createDeferred();
    const stopCalls: string[] = [];

    engine.registerAdapter({
      name: "slow",
      start: async () => {},
      stop: async () => {
        stopCalls.push("slow-started");
        await slowStopGate.promise;
        stopCalls.push("slow-finished");
      },
      onTick: async () => {},
      getMetrics: () => ({
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
        connected: true,
        health: undefined,
      }),
    });
    engine.registerAdapter({
      name: "fast",
      start: async () => {},
      stop: async () => {
        stopCalls.push("fast-started");
      },
      onTick: async () => {},
      getMetrics: () => ({
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
        connected: true,
        health: undefined,
      }),
    });
    await engine.start();

    const stopPromise = engine.stop("test");
    await Promise.resolve();

    expect(stopCalls).toEqual(["slow-started", "fast-started"]);

    slowStopGate.resolve();
    await stopPromise;
    expect(stopCalls).toEqual(["slow-started", "fast-started", "slow-finished"]);
  });

  test("start() after stop() emits error (engines are not restartable)", async () => {
    const engine = await createStartedEngineForLifecycleTest();
    await engine.stop();

    const errors: string[] = [];
    engine.bus.on("engine:error", (evt) => errors.push(evt.context));

    await engine.start();
    expect(errors).toContain("engine:start");
  });

  test("stop() aborts an in-flight start before the scheduler begins running", async () => {
    const beforeRunGate = createDeferred();
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
      beforeRun: async () => {
        await beforeRunGate.promise;
      },
    });
    engine.runtime.registerModel(createPumpModel());
    engine.runtime.spawn("pump", 1);

    const startPromise = engine.start();
    await engine.stop("startup cancelled");
    beforeRunGate.resolve();

    await expect(startPromise).resolves.toBeUndefined();
    expect(engine.scheduler.isRunning()).toBe(false);
    expect(engine.getMetrics().core.state).toBe("stopped");
  });

  test("adapter onTick() rejections are emitted as engine:error events", async () => {
    const engine = createTestEngine();
    const onTickError = new Promise<string>((resolve) => {
      engine.bus.on("engine:error", (evt) => {
        resolve(evt.context);
      });
    });

    engine.registerAdapter({
      name: "rejecting-adapter",
      start: async () => {},
      stop: async () => {},
      onTick: async () => {
        throw new Error("tick boom");
      },
      getMetrics: () => ({
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
        connected: false,
        health: undefined,
      }),
    });

    await engine.start();
    engine.scheduler.tick();

    await expect(onTickError).resolves.toBe("adapter:onTick:rejecting-adapter");
    await engine.stop();
  });

  test("getMetrics() tracks engine:error-derived counters", () => {
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    engine.bus.emit("engine:warn", { message: "overrun", context: "tick-overrun" });
    engine.bus.emit("engine:error", {
      error: new Error("breaker"),
      context: 'circuit-breaker asset="pump-001"',
    });
    engine.bus.emit("engine:error", {
      error: new Error("other"),
      context: "engine:start",
    });

    const metrics = engine.getMetrics().core;
    expect(metrics.engineErrorsCount).toBe(2);
    expect(metrics.tickOverrunsCount).toBe(1);
    expect(metrics.circuitBreakerTripsCount).toBe(1);
    expect(metrics.lastEngineError).toEqual({ context: "engine:start", message: "other" });
  });

  test("engine errors are recorded in the event log history", () => {
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    engine.bus.emit("engine:error", {
      error: new MiravoError("Asset quarantined.", "Remove it."),
      context: "circuit-breaker",
    });

    const [event] = engine.getEventLog({ type: "engine:error" }).events;
    expect(event).toMatchObject({
      type: "engine:error",
      context: "circuit-breaker",
      message: "Asset quarantined.",
      fix: "Remove it.",
    });
  });
});
