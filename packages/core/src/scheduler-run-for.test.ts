import { describe, expect, test } from "bun:test";
import { createEngine } from "./engine.ts";
import { Scheduler, type SchedulerOptions } from "./scheduler.ts";
import { createCoreStack, createPumpModel } from "./test-fixtures.ts";

function createScheduler(options: Partial<SchedulerOptions>) {
  const stack = createCoreStack(42);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1, ...options },
    stack.runtime,
    stack.graph,
    stack.lifecycle,
    stack.faults,
    stack.bus,
  );
  stack.runtime.registerModel(createPumpModel());
  stack.runtime.spawn("pump", 1);
  return { scheduler, bus: stack.bus };
}

function createRunForEngine(pauseAtSimulationSeconds: number, timeMultiplier = 1000) {
  const engine = createEngine({
    factoryName: "run-for",
    seed: 7,
    tickIntervalMs: 10,
    timeMultiplier,
    pauseAtSimulationSeconds,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel(createPumpModel());
  engine.runtime.spawn("pump", 2);
  return engine;
}

function waitForPaused(engine: ReturnType<typeof createRunForEngine>): Promise<void> {
  return new Promise((resolve) => {
    engine.bus.on("engine:state-changed", (evt) => {
      if (evt.to === "paused") resolve();
    });
  });
}

describe("pause target (--run-for)", () => {
  const cases = [
    { name: "whole ticks, single step", options: { timeMultiplier: 1 }, target: 10, ticks: 10 },
    {
      name: "short final tick, single step",
      options: { timeMultiplier: 1 },
      target: 10.4,
      ticks: 11,
    },
    {
      name: "fractional multiplier with substeps",
      options: { timeMultiplier: 7.3 },
      target: 100,
      ticks: 14,
    },
    {
      name: "1000x capped substeps",
      options: { timeMultiplier: 1000, maxSubsteps: 60 },
      target: 28_800,
      ticks: 29,
    },
    {
      name: "custom step size and tick interval",
      options: { tickIntervalMs: 250, timeMultiplier: 20, maxStepS: 0.5 },
      target: 33.3,
      ticks: 7,
    },
  ];

  for (const { name, options, target, ticks } of cases) {
    test(`lands exactly on the target: ${name}`, () => {
      const { scheduler, bus } = createScheduler(options);
      const completed: number[] = [];
      bus.on("tick:complete", (evt) => completed.push(evt.simulationTime));
      let reached = 0;
      scheduler.setPauseTarget(target);
      scheduler.onPauseTargetReached(() => reached++);

      for (let i = 0; i < ticks; i++) scheduler.tick();

      expect(scheduler.getSimulationTime()).toBe(target);
      expect(completed.at(-1)).toBe(target);
      expect(completed.slice(0, -1).every((t) => t < target)).toBe(true);
      expect(scheduler.getTickCount()).toBe(ticks);
      expect(scheduler.hasReachedPauseTarget()).toBe(true);
      expect(reached).toBe(1);
    });
  }

  test("setPauseTarget rejects a target at or before the current simulation time", () => {
    const { scheduler } = createScheduler({});
    scheduler.tick();
    expect(() => scheduler.setPauseTarget(1)).toThrow("Invalid pause target");
  });
});

describe("engine --run-for", () => {
  test("pauses at the exact target, exposes it in metrics, and resume continues past it", async () => {
    const engine = createRunForEngine(100);
    const paused = waitForPaused(engine);
    await engine.start();
    await paused;

    const frozen = engine.getMetrics().core;
    expect(frozen.state).toBe("paused");
    expect(frozen.simulationTimeSeconds).toBe(100);
    expect(frozen.pauseAtSimulationSeconds).toBe(100);
    expect(frozen.tickCount).toBe(10);

    await Bun.sleep(80);
    expect(engine.getMetrics().core.tickCount).toBe(frozen.tickCount);

    const resumed = await engine.execute({ type: "resume" });
    expect(resumed.success).toBe(true);
    await Bun.sleep(80);
    const after = engine.getMetrics().core;
    expect(after.state).toBe("running");
    expect(after.pauseAtSimulationSeconds).toBeUndefined();
    expect(after.simulationTimeSeconds).toBeGreaterThan(100);
    await engine.stop();
  });

  test("two runs with the same seed and target end in identical state", async () => {
    async function runToTarget() {
      const engine = createRunForEngine(250.5);
      const paused = waitForPaused(engine);
      await engine.start();
      await paused;
      const values = [...engine.graph.snapshot().assets].map(
        ([id, node]) =>
          [id, [...node.members].map(([name, m]) => [name, m.value, m.quality])] as const,
      );
      const time = engine.getMetrics().core.simulationTimeSeconds;
      await engine.stop();
      return { values, time };
    }

    const first = await runToTarget();
    const second = await runToTarget();

    expect(first.time).toBe(250.5);
    expect(second).toEqual(first);
    expect(first.values.length).toBe(2);
  });
});
