import { describe, expect, test } from "bun:test";
import type { AssetModel } from "@miravo/shared";
import type { SchedulerOptions } from "./scheduler.ts";
import { Scheduler } from "./scheduler.ts";
import { createCoreStack, createPumpModel } from "./test-fixtures.ts";

function createSimulation(model: AssetModel, options: Partial<SchedulerOptions> = {}) {
  const stack = createCoreStack(42);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1, ...options },
    stack.runtime,
    stack.graph,
    stack.lifecycle,
    stack.faults,
    stack.bus,
  );
  stack.runtime.registerModel(model);
  const asset = stack.runtime.spawn(model.model.name, 1)[0];
  if (!asset) throw new Error("Expected one spawned asset. Check the test model.");
  return { ...stack, scheduler, asset };
}

const TIME_MODEL = createPumpModel({
  members: {
    running: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
    signal: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: { type: "noise", center: 10, stddev: 0 },
    },
    mode: {
      kind: "variable",
      data_type: "String",
      access: "read",
      generator: {
        type: "state-machine",
        states: ["on", "off"],
        initial: "on",
        transitions: [
          { from: "on", to: "off", rate_per_hour: 120 },
          { from: "off", to: "on", rate_per_hour: 120 },
        ],
      },
    },
    impact: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "impulse",
        baseline: 0,
        amplitude: 8,
        rate_per_hour: 120,
        duration_s: 3,
        decay: 0.5,
      },
    },
  },
  lifecycle: {
    running_member: "running",
    stages: [{ name: "healthy", duration_hours: [100, 100], effects: {} }],
  },
  faults: [
    {
      name: "random",
      trigger: { rate_per_hour: 120 },
      effects: { signal: { offset: 5, duration_s: 5, onset_s: 2, recovery_s: 2 } },
    },
    {
      name: "manual",
      trigger: { rate_per_hour: 0 },
      effects: { signal: { offset: 2, duration_s: 10 } },
    },
  ],
});

function runSpan(timeMultiplier: number) {
  const { asset, bus, runtime, scheduler } = createSimulation(TIME_MODEL, { timeMultiplier });
  const timeline: Array<readonly [string, string, number]> = [];
  bus.on("fault:triggered", ({ fault }) =>
    timeline.push(["triggered", fault, scheduler.getSimulationTime()]),
  );
  bus.on("fault:cleared", ({ fault }) =>
    timeline.push(["cleared", fault, scheduler.getSimulationTime()]),
  );
  let publications = 0;
  bus.on("tick:complete", () => publications++);
  runtime.triggerFault(asset.id, "manual");
  const samples: unknown[] = [];
  for (let seconds = timeMultiplier; seconds <= 600; seconds += timeMultiplier) {
    scheduler.tick();
    if (seconds % 60 === 0) samples.push([...asset.previousProcessValues]);
  }
  return { timeline, samples, publications, hours: asset.operatingHours };
}

describe("simulated-time scheduler", () => {
  test("60x substeps preserve seeded fault timelines, generators and operating hours over 600 seconds", () => {
    const normal = runSpan(1);
    const accelerated = runSpan(60);
    expect(normal.timeline.length).toBeGreaterThan(10);
    expect(accelerated.timeline).toEqual(normal.timeline);
    expect(accelerated.samples).toEqual(normal.samples);
    expect(normal.hours).toBeCloseTo(600 / 3600, 12);
    expect(accelerated.hours).toBe(normal.hours);
    expect(normal.publications).toBe(600);
    expect(accelerated.publications).toBe(10);
    expect(normal.timeline.filter(([, fault]) => fault === "manual")).toEqual([
      ["triggered", "manual", 0],
      ["cleared", "manual", 11],
    ]);
  });

  test("publishes one final delta, omitting a member that changes and returns to its starting value", () => {
    const model = createPumpModel({
      members: {
        cycle: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "step", values: [0, 1], interval: 30 },
        },
        ramp: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "ramp",
            start_value: 0,
            start_time: 0,
            rate: 2,
            duration: 120,
            min: null,
            max: null,
          },
        },
      },
    });
    const { bus, scheduler, asset } = createSimulation(model, { timeMultiplier: 60 });
    const ticks: Array<{ time: number; changes: readonly string[]; values: readonly unknown[] }> =
      [];
    bus.on("tick:complete", (event) =>
      ticks.push({
        time: event.simulationTime,
        changes: event.delta.memberChanged.map(({ memberName }) => memberName),
        values: event.delta.memberChanged.map(({ value }) => value),
      }),
    );
    scheduler.tick();
    scheduler.tick();
    expect(ticks).toEqual([
      { time: 60, changes: ["cycle", "ramp"], values: [0, 120] },
      { time: 120, changes: ["ramp"], values: [240] },
    ]);
    expect(asset.members.get("cycle")?.value).toBe(0);
    expect(asset.members.get("ramp")?.timestamp).toBe(120);
  });

  test("max_substeps caps equal steps and Nyquist uses the capped simulated step", () => {
    const model = createPumpModel({
      lifecycle: {
        stages: [
          { name: "first", duration_hours: [10 / 3600, 10 / 3600], effects: {} },
          { name: "last", duration_hours: [100, 100], effects: {} },
        ],
      },
    });
    const { bus, scheduler } = createSimulation(model, {
      timeMultiplier: 150,
      maxStepS: 1,
      maxSubsteps: 3,
    });
    const transitions: number[] = [];
    bus.on("lifecycle:changed", () => transitions.push(scheduler.getSimulationTime()));
    scheduler.tick();
    expect(transitions).toEqual([50]);
    // Default pump period is 60s; a capped 50s step requires at least 100s.
    expect(() => scheduler.start()).toThrow("Nyquist limit 100s");
    scheduler.stop();
    const resolved = createSimulation(model, { timeMultiplier: 60 });
    resolved.scheduler.start();
    expect(resolved.scheduler.isRunning()).toBe(true);
    resolved.scheduler.stop();
  });

  test.each([
    { maxStepS: 0 },
    { maxStepS: Number.POSITIVE_INFINITY },
    { maxSubsteps: 0 },
    { maxSubsteps: 1.5 },
  ])("rejects invalid substep settings %j", (options) => {
    expect(() => createSimulation(TIME_MODEL, options)).toThrow("Invalid max");
  });
});
