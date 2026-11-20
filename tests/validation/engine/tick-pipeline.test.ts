import { describe, expect, test } from "bun:test";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import type { AssetModel } from "../../../packages/shared/src/types.ts";

function makeTestModel(overrides?: Partial<AssetModel>): AssetModel {
  return {
    schema_version: "2",
    model: { name: "test-pump" },
    parameters: {
      rated_rpm: { type: "float", default: 1500, unit: "rpm" },
    },
    members: {
      rpm: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "rpm",
        eu_range: [0, 3000],
        generator: {
          type: "sine",
          center: "$param.rated_rpm",
          amplitude: 50,
          period: 60,
        },
        observation_effects: [{ type: "white_noise", strength: 0.1 }],
      },
      flow: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "m3/h",
        eu_range: [0, 200],
        generator: {
          type: "correlated",
          source: "rpm",
          factor: 0.03,
          offset: 0,
        },
      },
    },
    lifecycle: {
      stages: [{ name: "healthy", duration_hours: [5000, 10000], effects: {} }],
    },
    ...overrides,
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

describe("tick-pipeline: two-layer model", () => {
  test("an observation outlier is added after the fault multiplier", () => {
    const model = makeTestModel({
      faults: [
        {
          name: "test_fault",
          trigger: { rate_per_hour: 1e9 },
          effects: {
            rpm: { multiplier: 1.5, duration_s: 100 },
          },
        },
      ],
    });

    const rpm = model.members.rpm;
    if (!rpm) throw new Error("Expected RPM member in the test model.");
    const { runtime, scheduler } = createStack();
    runtime.registerModel({
      ...model,
      members: {
        ...model.members,
        rpm: { ...rpm, observation_effects: [{ type: "outlier", probability: 1, magnitude: 0.1 }] },
      },
    });
    runtime.spawn("test-pump", 1);

    scheduler.tick();
    scheduler.tick();

    const node = getNode(runtime);
    expect(node?.activeFaults.has("test_fault")).toBe(true);
    const processRpm = node?.previousProcessValues.get("rpm");
    const observedRpm = node?.members.get("rpm")?.value;
    if (typeof processRpm !== "number" || typeof observedRpm !== "number") {
      throw new Error("Expected numeric process and observed RPM.");
    }
    expect(processRpm).toBeGreaterThan(1500);
    expect(Math.abs(observedRpm - processRpm)).toBeCloseTo(300, 6);
  });

  test("quality is good by default — faults do NOT degrade quality", () => {
    const model = makeTestModel({
      faults: [
        {
          name: "active_fault",
          trigger: { rate_per_hour: 1e9 },
          effects: {
            rpm: { multiplier: 1.2, duration_s: 100 },
          },
        },
      ],
    });

    const { runtime, scheduler } = createStack();
    runtime.registerModel(model);
    runtime.spawn("test-pump", 1);

    for (let i = 0; i < 5; i++) {
      scheduler.tick();
    }

    const node = getNode(runtime);
    expect(node).toBeDefined();
    if (!node) throw new Error("expected asset node");

    const rpmMember = node.members.get("rpm");
    expect(rpmMember).toBeDefined();
    expect(rpmMember?.quality).toBe("good");

    const flowMember = node.members.get("flow");
    expect(flowMember).toBeDefined();
    expect(flowMember?.quality).toBe("good");
  });

  test("same seed produces bit-identical output", () => {
    const model = makeTestModel();

    const stack1 = createStack(42);
    stack1.runtime.registerModel(model);
    stack1.runtime.spawn("test-pump", 1);

    const values1: number[] = [];
    for (let i = 0; i < 20; i++) {
      stack1.scheduler.tick();
      const node = getNode(stack1.runtime);
      const v = node?.members.get("rpm")?.value;
      if (typeof v === "number") values1.push(v);
    }

    const stack2 = createStack(42);
    stack2.runtime.registerModel(model);
    stack2.runtime.spawn("test-pump", 1);

    const values2: number[] = [];
    for (let i = 0; i < 20; i++) {
      stack2.scheduler.tick();
      const node = getNode(stack2.runtime);
      const v = node?.members.get("rpm")?.value;
      if (typeof v === "number") values2.push(v);
    }

    expect(values1.length).toBe(20);
    expect(values2.length).toBe(20);

    for (let i = 0; i < values1.length; i++) {
      expect(values1[i]).toBe(values2[i]);
    }
  });

  test("correlated generators read process values, not observed values", () => {
    const { runtime, scheduler } = createStack(42);
    runtime.registerModel(makeTestModel());
    runtime.spawn("test-pump", 1);

    const processRpms: number[] = [];
    const flows: number[] = [];

    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      const node = getNode(runtime);
      if (!node) continue;

      const processRpm = node.previousProcessValues.get("rpm");
      const flow = node.members.get("flow")?.value;
      if (typeof processRpm === "number") processRpms.push(processRpm);
      if (typeof flow === "number") flows.push(flow);
    }

    expect(processRpms).toHaveLength(50);
    expect(flows).toHaveLength(50);
    for (let i = 0; i < 50; i++) {
      const expectedFlow = (processRpms[i] as number) * 0.03;
      const actualFlow = flows[i] as number;
      expect(Math.abs(actualFlow - expectedFlow)).toBeLessThan(0.01);
    }
  });

  test("observation effects are skipped for gated-off members", () => {
    const model: AssetModel = {
      schema_version: "2",
      model: { name: "test-gate" },
      parameters: {},
      members: {
        run_cmd: {
          kind: "variable",
          data_type: "Boolean",
          access: "readwrite",
          default: false,
        },
        speed: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "rpm",
          eu_range: [0, 3000],
          generator: {
            type: "gate",
            enabled_member: "run_cmd",
            disabled_value: 0,
            input: {
              generator: {
                type: "sine",
                center: 1500,
                amplitude: 50,
                period: 60,
              },
            },
          },
          observation_effects: [{ type: "white_noise", strength: 0.1 }],
        },
      },
      lifecycle: {
        stages: [{ name: "healthy", duration_hours: [5000, 10000], effects: {} }],
      },
    };

    const { runtime, scheduler } = createStack();
    runtime.registerModel(model);
    runtime.spawn("test-gate", 1);

    for (let i = 0; i < 30; i++) {
      scheduler.tick();
    }

    const node = getNode(runtime);
    expect(node).toBeDefined();
    if (!node) throw new Error("expected asset node");

    expect(node.previousProcessValues.get("speed")).toBe(0);
    expect(node.members.get("speed")?.value).toBe(0);
    expect(node.members.get("speed")?.quality).toBe("good");

    runtime.setMemberValue(node.id, "run_cmd", true);
    for (let i = 0; i < 5; i++) {
      scheduler.tick();
    }

    const processSpeed = node.previousProcessValues.get("speed");
    const observedSpeed = node.members.get("speed")?.value;
    expect(typeof processSpeed).toBe("number");
    expect(typeof observedSpeed).toBe("number");
    expect(observedSpeed).not.toBe(processSpeed);
  });

  test("faults do not trigger on first tick", () => {
    const model = makeTestModel({
      faults: [
        {
          name: "instant_fault",
          trigger: { rate_per_hour: 1e9 },
          effects: {
            rpm: { multiplier: 1.5, duration_s: 100 },
          },
        },
      ],
    });

    const { runtime, scheduler } = createStack();
    runtime.registerModel(model);
    runtime.spawn("test-pump", 1);

    scheduler.tick();

    const node = getNode(runtime);
    expect(node).toBeDefined();
    if (!node) throw new Error("expected asset node");
    expect(node.activeFaults.size).toBe(0);

    scheduler.tick();
    expect(node.activeFaults.has("instant_fault")).toBe(true);
  });
});
