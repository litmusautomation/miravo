import { describe, expect, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import { Scheduler } from "./scheduler.ts";
import { createCoreStack, createPumpModel } from "./test-fixtures.ts";

function createSchedulerWithPump(tickIntervalMs = 1000, timeMultiplier = 1) {
  const { runtime, graph, lifecycle, faults, bus } = createCoreStack();
  const scheduler = new Scheduler(
    { tickIntervalMs, timeMultiplier },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  runtime.registerModel(createPumpModel());
  runtime.spawn("pump", 1);
  return { scheduler, runtime, graph, bus };
}

describe("Scheduler pause/resume", () => {
  test("pause() marks a running scheduler paused without changing tick count", () => {
    const { scheduler } = createSchedulerWithPump(1000);

    scheduler.start();
    scheduler.tick();
    const ticksBefore = scheduler.getTickCount();
    expect(ticksBefore).toBe(1);

    scheduler.pause();
    expect(scheduler.isPaused()).toBe(true);

    const ticksAfterPause = scheduler.getTickCount();
    expect(ticksAfterPause).toBe(ticksBefore);

    scheduler.stop();
  });

  test("resume() clears paused state and allows controlled ticks", () => {
    const { scheduler } = createSchedulerWithPump(1000);

    scheduler.start();
    scheduler.tick();
    scheduler.pause();
    const ticksAtPause = scheduler.getTickCount();

    scheduler.resume();
    expect(scheduler.isPaused()).toBe(false);
    scheduler.tick();

    expect(scheduler.getTickCount()).toBe(ticksAtPause + 1);
    scheduler.stop();
  });

  test("manual tick() still works while paused", () => {
    const { scheduler } = createSchedulerWithPump();

    scheduler.pause();
    scheduler.tick();

    expect(scheduler.getTickCount()).toBe(1);
  });

  test("stop() clears paused state", () => {
    const { scheduler } = createSchedulerWithPump(10);

    scheduler.start();
    scheduler.pause();
    expect(scheduler.isPaused()).toBe(true);

    scheduler.stop();
    expect(scheduler.isPaused()).toBe(false);
  });
});

describe("Scheduler setTimeMultiplier / getTimeMultiplier", () => {
  test("setTimeMultiplier rejects non-positive values", () => {
    const { scheduler } = createSchedulerWithPump();

    expect(() => scheduler.setTimeMultiplier(0)).toThrow(MiravoError);
    expect(() => scheduler.setTimeMultiplier(-1)).toThrow(MiravoError);
    expect(() => scheduler.setTimeMultiplier(Number.NaN)).toThrow(MiravoError);
    expect(() => scheduler.setTimeMultiplier(Number.POSITIVE_INFINITY)).toThrow(MiravoError);
  });

  test("changed multiplier affects subsequent ticks", () => {
    const { scheduler } = createSchedulerWithPump(1000, 1);

    expect(scheduler.getTimeMultiplier()).toBe(1);
    scheduler.tick();
    expect(scheduler.getSimulationTime()).toBeCloseTo(1.0);

    scheduler.setTimeMultiplier(5);
    expect(scheduler.getTimeMultiplier()).toBe(5);
    scheduler.tick();
    expect(scheduler.getSimulationTime()).toBeCloseTo(6.0);

    scheduler.setTimeMultiplier(0.5);
    scheduler.tick();
    expect(scheduler.getSimulationTime()).toBeCloseTo(6.5);
  });
});
