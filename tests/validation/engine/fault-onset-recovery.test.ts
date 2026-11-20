import { describe, expect, test } from "bun:test";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import type { AssetModel } from "../../../packages/shared/src/types.ts";

function makeOnsetModel(onsetTicks: number, recoveryTicks?: number): AssetModel {
  return {
    schema_version: "2",
    model: { name: "onset-test" },
    parameters: {},
    members: {
      pressure: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "bar",
        eu_range: [0, 10],
        generator: {
          type: "noise",
          center: 5,
          stddev: 0,
        },
      },
    },
    lifecycle: {
      stages: [{ name: "healthy", duration_hours: [99999, 99999], effects: {} }],
    },
    faults: [
      {
        name: "test_fault",
        trigger: { rate_per_hour: 0 },
        effects: {
          pressure: {
            offset: 2.0,
            onset_s: onsetTicks,
            ...(recoveryTicks !== undefined ? { recovery_s: recoveryTicks } : {}),
            duration_s: 100,
          },
        },
      },
    ],
  };
}

function makeConcurrentFaultModel(): AssetModel {
  return {
    schema_version: "2",
    model: { name: "concurrent-test" },
    parameters: {},
    members: {
      pressure: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "bar",
        eu_range: [0, 20],
        generator: {
          type: "noise",
          center: 5,
          stddev: 0,
        },
      },
    },
    lifecycle: {
      stages: [{ name: "healthy", duration_hours: [99999, 99999], effects: {} }],
    },
    faults: [
      {
        name: "fault_a",
        trigger: { rate_per_hour: 0 },
        effects: {
          pressure: {
            offset: 2.0,
            onset_s: 5,
            duration_s: 200,
          },
        },
      },
      {
        name: "fault_b",
        trigger: { rate_per_hour: 0 },
        effects: {
          pressure: {
            multiplier: 1.5,
            onset_s: 10,
            duration_s: 200,
          },
        },
      },
    ],
  };
}

function createStack(seed = 42) {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const rng = createSeededRNG(seed);
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, rng, lifecycle, faults);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  return { bus, graph, rng, lifecycle, faults, runtime, scheduler };
}

function getNode(runtime: AssetRuntime) {
  const entries = [...runtime.getAssets()];
  return entries[0]?.[1];
}

function getAssetId(runtime: AssetRuntime): string | undefined {
  const entries = [...runtime.getAssets()];
  return entries[0]?.[0];
}

function getProcessValue(runtime: AssetRuntime, memberName: string): number | undefined {
  const node = getNode(runtime);
  if (!node) return undefined;
  const v = node.previousProcessValues.get(memberName);
  return typeof v === "number" ? v : undefined;
}

function requireAssetId(runtime: AssetRuntime): string {
  const id = getAssetId(runtime);
  expect(id).toBeDefined();
  if (id === undefined) throw new Error("expected asset id");
  return id;
}

describe("fault-onset-recovery: onset ramp", () => {
  test("onset ramps linearly over configured ticks (onset_s=10)", () => {
    const onsetTicks = 10;
    const { runtime, scheduler } = createStack();
    const model = makeOnsetModel(onsetTicks);
    runtime.registerModel(model);
    runtime.spawn("onset-test", 1);

    for (let i = 0; i < 3; i++) scheduler.tick();
    const baseline = getProcessValue(runtime, "pressure");
    expect(baseline).toBeDefined();
    if (baseline === undefined) throw new Error("expected baseline");
    expect(baseline).toBeCloseTo(5, 1);

    const assetId = requireAssetId(runtime);
    runtime.triggerFault(assetId, "test_fault");

    const values: number[] = [];
    for (let t = 0; t < onsetTicks + 5; t++) {
      scheduler.tick();
      const v = getProcessValue(runtime, "pressure");
      if (v !== undefined) values.push(v);
    }

    for (let i = 1; i < Math.min(values.length, onsetTicks); i++) {
      const cur = values[i];
      const prev = values[i - 1];
      expect(cur).toBeDefined();
      expect(prev).toBeDefined();
      if (typeof cur !== "number" || typeof prev !== "number") throw new Error("expected numbers");
      expect(cur).toBeGreaterThanOrEqual(prev - 0.01);
    }

    const finalValue = values[values.length - 1];
    expect(finalValue).toBeDefined();
    if (finalValue === undefined) throw new Error("expected final value");
    expect(finalValue).toBeCloseTo(7.0, 0);
  });

  test("instant onset (onset_s=1) applies full effect immediately", () => {
    const { runtime, scheduler } = createStack();
    const model = makeOnsetModel(1);
    runtime.registerModel(model);
    runtime.spawn("onset-test", 1);

    for (let i = 0; i < 3; i++) scheduler.tick();

    const assetId = requireAssetId(runtime);
    runtime.triggerFault(assetId, "test_fault");

    scheduler.tick();
    const v = getProcessValue(runtime, "pressure");
    expect(v).toBeDefined();
    if (v === undefined) throw new Error("expected pressure");
    expect(v).toBeCloseTo(7.0, 0);
  });
});

describe("fault-onset-recovery: recovery ramp", () => {
  test("recovery ramps down after fault clear (recovery_s=10)", () => {
    const onsetTicks = 1;
    const recoveryTicks = 10;
    const { runtime, scheduler } = createStack();
    const model = makeOnsetModel(onsetTicks, recoveryTicks);
    runtime.registerModel(model);
    runtime.spawn("onset-test", 1);

    for (let i = 0; i < 3; i++) scheduler.tick();

    const assetId = requireAssetId(runtime);
    runtime.triggerFault(assetId, "test_fault");

    for (let i = 0; i < 5; i++) scheduler.tick();
    const faultedValue = getProcessValue(runtime, "pressure");
    expect(faultedValue).toBeDefined();
    if (faultedValue === undefined) throw new Error("expected faulted pressure");
    expect(faultedValue).toBeCloseTo(7.0, 0);

    runtime.clearFault(assetId, "test_fault");

    const recoveryValues: number[] = [];
    for (let t = 0; t < recoveryTicks + 5; t++) {
      scheduler.tick();
      const v = getProcessValue(runtime, "pressure");
      if (v !== undefined) recoveryValues.push(v);
    }

    for (let i = 1; i < Math.min(recoveryValues.length, recoveryTicks); i++) {
      const cur = recoveryValues[i];
      const prev = recoveryValues[i - 1];
      expect(cur).toBeDefined();
      expect(prev).toBeDefined();
      if (typeof cur !== "number" || typeof prev !== "number") throw new Error("expected numbers");
      expect(cur).toBeLessThanOrEqual(prev + 0.01);
    }

    const recoveredValue = recoveryValues[recoveryValues.length - 1];
    expect(recoveredValue).toBeDefined();
    if (recoveredValue === undefined) throw new Error("expected recovered value");
    expect(recoveredValue).toBeCloseTo(5.0, 0);
  });
});

describe("fault-onset-recovery: concurrent faults", () => {
  test("multiple concurrent faults apply independently", () => {
    const { runtime, scheduler } = createStack();
    const model = makeConcurrentFaultModel();
    runtime.registerModel(model);
    runtime.spawn("concurrent-test", 1);

    for (let i = 0; i < 3; i++) scheduler.tick();
    const baseline = getProcessValue(runtime, "pressure");
    expect(baseline).toBeDefined();
    if (baseline === undefined) throw new Error("expected baseline");
    expect(baseline).toBeCloseTo(5.0, 0);

    const assetId = requireAssetId(runtime);
    runtime.triggerFault(assetId, "fault_a");
    runtime.triggerFault(assetId, "fault_b");

    for (let i = 0; i < 15; i++) scheduler.tick();

    const combinedValue = getProcessValue(runtime, "pressure");
    expect(combinedValue).toBeDefined();
    if (combinedValue === undefined) throw new Error("expected combined pressure");

    expect(combinedValue).toBeGreaterThan(baseline + 2);
    expect(combinedValue).toBeGreaterThan(baseline * 1.5);
  });
});
