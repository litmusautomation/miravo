import { describe, expect, test } from "bun:test";
import { createTestEngine } from "./test-fixtures.ts";

describe("shutdown verification", () => {
  test("engine.stop() halts scheduler and clears all bus listeners", async () => {
    const engine = createTestEngine({ tickIntervalMs: 1000, pumpCount: 100 });

    let tickCount = 0;
    engine.bus.on("tick:complete", () => {
      tickCount++;
    });
    expect(engine.bus.all.size).toBeGreaterThanOrEqual(1);

    await engine.start();
    for (let i = 0; i < 3; i++) {
      engine.scheduler.tick();
    }

    expect(engine.scheduler.isRunning()).toBe(true);
    expect(engine.scheduler.getTickCount()).toBe(3);
    expect(tickCount).toBe(3);

    const tickCountAtStop = engine.scheduler.getTickCount();
    await engine.stop();

    expect(engine.scheduler.isRunning()).toBe(false);
    expect(engine.bus.all.size).toBe(0);

    expect(engine.scheduler.getTickCount()).toBe(tickCountAtStop);
  });

  test("engine.stop() drains a registered adapter before clearing the bus", async () => {
    const engine = createTestEngine();

    const stopOrder: string[] = [];

    const stubAdapter = {
      name: "stub",
      start: async () => {},
      stop: async () => {
        const busStillHasListeners = engine.bus.all.size > 0;
        stopOrder.push(busStillHasListeners ? "adapter:bus-live" : "adapter:bus-dead");
      },
      onTick: async () => {},
      getMetrics: () => ({
        connected: false,
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
      }),
    };

    engine.registerAdapter(stubAdapter);
    await engine.start();

    engine.bus.on("engine:stopped", () => stopOrder.push("bus:engine-stopped"));

    await engine.stop();

    expect(stopOrder).toEqual(["bus:engine-stopped", "adapter:bus-live"]);
    expect(engine.bus.all.size).toBe(0);
  });

  test("engine.stop() swallows adapter stop() errors and emits to bus", async () => {
    const engine = createTestEngine();

    const errors: string[] = [];
    engine.bus.on("engine:error", (evt) => errors.push(evt.context));

    engine.registerAdapter({
      name: "bad-adapter",
      start: async () => {},
      stop: async () => {
        throw new Error("adapter went boom");
      },
      onTick: async () => {},
      getMetrics: () => ({
        connected: false,
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
      }),
    });
    await engine.start();

    await expect(engine.stop()).resolves.toBeUndefined();
    expect(errors).toContain("adapter:stop:bad-adapter");
  });
});

describe("memory leak detection", () => {
  test("graph member count stays constant across 1000 ticks (no entry accumulation)", () => {
    const engine = createTestEngine({ pumpCount: 100 });

    const countMembers = () => {
      let total = 0;
      for (const [, node] of engine.graph.getNodes()) {
        total += node.members.size;
      }
      return total;
    };

    for (let i = 0; i < 10; i++) engine.scheduler.tick();
    const sizeAfterWarmup = countMembers();

    for (let i = 0; i < 1_000; i++) engine.scheduler.tick();

    expect(countMembers()).toBe(sizeAfterWarmup);
    expect(countMembers()).toBe(100 * 3);
  });
});
