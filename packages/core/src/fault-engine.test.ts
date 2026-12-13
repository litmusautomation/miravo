import { describe, expect, test } from "bun:test";
import { createEventBus } from "./event-bus.ts";
import { FaultEngine } from "./fault-engine.ts";
import type { CompiledModel } from "./model-compiler.ts";
import { compileModel } from "./model-compiler.ts";
import { createSeededRNG } from "./rng.ts";
import { createPumpModel, createTestAsset } from "./test-fixtures.ts";

const FAULT_MODEL_INPUT = createPumpModel({
  members: {
    vibration: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      unit: "mm/s",
      generator: { type: "noise", center: 2.5, stddev: 0.3 },
    },
    status: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: { type: "step", values: [1], interval: 1 },
    },
  },
  faults: [
    {
      name: "cavitation",
      trigger: { rate_per_hour: 1e9, condition: "vibration > 5" },
      effects: {
        vibration: { spike: 3.0, duration_s: 5 },
        status: "faulted",
      },
    },
  ],
});

const FAULT_MODEL = compileModel(FAULT_MODEL_INPUT);

function createFaultStack(vibration: number) {
  const engine = new FaultEngine();
  const rng = createSeededRNG(42);
  const bus = createEventBus();
  const asset = createTestAsset({
    lifecycleStage: "normal",
    members: new Map([["vibration", { value: vibration, timestamp: 0, quality: "good" }]]),
    previousProcessValues: new Map([["_tick_populated", 1]]),
  });
  return { engine, rng, bus, asset: asset };
}

function runFaultCycles(
  n: number,
  engine: FaultEngine,
  asset: ReturnType<typeof createFaultStack>["asset"],
  model: CompiledModel,
  rng: ReturnType<typeof createFaultStack>["rng"],
  bus: ReturnType<typeof createFaultStack>["bus"],
): number {
  let affected = 0;
  for (let i = 0; i < n; i++) {
    engine.evaluateFaults(asset, model, rng, bus);
    const value = engine.applyFaultEffects(1, "vibration", asset, model);
    if (value !== 1) affected++;
  }
  return affected;
}

describe("FaultEngine", () => {
  test("seeded one-second fault retains five seconds of activation and the onset profile", () => {
    const model = compileModel(
      createPumpModel({
        members: FAULT_MODEL_INPUT.members,
        faults: [
          {
            name: "timed",
            trigger: { rate_per_hour: 3600, condition: "vibration > 5" },
            effects: { vibration: { offset: 5, duration_s: 5, onset_s: 5 } },
          },
        ],
      }),
    );
    const { engine, bus, asset } = createFaultStack(6);
    const rng = createSeededRNG(1);
    const active: boolean[] = [];
    const values: unknown[] = [];
    for (let second = 0; second < 6; second++) {
      engine.evaluateFaults(asset, model, rng, bus, 1);
      active.push(asset.activeFaults.has("timed"));
      values.push(engine.applyFaultEffects(1, "vibration", asset, model));
      asset.members.set("vibration", { value: 1, quality: "good", timestamp: second + 1 });
    }
    expect(active).toEqual([true, true, true, true, true, false]);
    expect(values).toEqual([1, 2, 3, 4, 5, 1]);
  });

  test("fractional simulated seconds advance onset and recovery ramps", () => {
    const model = compileModel(
      createPumpModel({
        members: FAULT_MODEL_INPUT.members,
        faults: [
          {
            name: "fractional",
            trigger: { rate_per_hour: 0 },
            effects: { vibration: { offset: 4, onset_s: 0.5, recovery_s: 0.5 } },
          },
        ],
      }),
    );
    const { engine, rng, bus, asset } = createFaultStack(1);
    const fault = model.faults?.[0];
    if (!fault) throw new Error("Expected fractional fault in test model.");
    engine.triggerFault(asset, fault, bus);
    engine.evaluateFaults(asset, model, rng, bus, 0.25);
    expect(engine.applyFaultEffects(1, "vibration", asset, model)).toBe(3);
    engine.evaluateFaults(asset, model, rng, bus, 0.25);
    expect(engine.applyFaultEffects(1, "vibration", asset, model)).toBe(5);
    engine.clearFault(asset, "fractional", bus);
    engine.evaluateFaults(asset, model, rng, bus, 0.25);
    expect(engine.applyFaultEffects(1, "vibration", asset, model)).toBe(3);
    engine.evaluateFaults(asset, model, rng, bus, 0.25);
    expect(engine.applyFaultEffects(1, "vibration", asset, model)).toBe(1);
  });

  test.each([1, 60])(
    "20 events/hour stays within six-sigma bounds over 100 simulated hours at dt=%s",
    (dt) => {
      const model = compileModel(
        createPumpModel({
          members: FAULT_MODEL_INPUT.members,
          faults: [
            {
              name: "random",
              trigger: { rate_per_hour: 20 },
              effects: { vibration: { offset: 1 } },
            },
          ],
        }),
      );
      const { engine, rng, bus, asset } = createFaultStack(1);
      let triggers = 0;
      bus.on("fault:triggered", () => triggers++);
      for (let seconds = 0; seconds < 360000; seconds += dt) {
        engine.evaluateFaults(asset, model, rng, bus, dt);
        engine.clearFault(asset, "random", bus);
      }
      // Bernoulli observations of a Poisson arrival: N * (1 - exp(-rate*dt/3600)).
      // At 1s expected=1994.45, at 60s expected=1700.81, six sigma < 268.
      if (dt === 1) {
        expect(triggers).toBeGreaterThan(1726);
        expect(triggers).toBeLessThan(2263);
      } else {
        expect(triggers).toBeGreaterThan(1491);
        expect(triggers).toBeLessThan(1911);
      }
    },
  );

  test("triggers fault when condition met", () => {
    const { engine, rng, bus, asset } = createFaultStack(6.0);

    const events: string[] = [];
    bus.on("fault:triggered", (evt) => events.push(evt.fault));

    engine.evaluateFaults(asset, FAULT_MODEL, rng, bus);

    expect(asset.activeFaults.has("cavitation")).toBe(true);
    expect(events).toContain("cavitation");
  });

  test("does not trigger fault when condition not met", () => {
    const { engine, rng, bus, asset } = createFaultStack(3.0);

    engine.evaluateFaults(asset, FAULT_MODEL, rng, bus);

    expect(asset.activeFaults.has("cavitation")).toBe(false);
  });

  test("triggers fault when all AND clauses are met", () => {
    const model = compileModel(
      createPumpModel({
        members: {
          vibration: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "mm/s",
            generator: { type: "noise", center: 2.5, stddev: 0.3 },
          },
          pressure: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "bar",
            generator: { type: "step", values: [2.0], interval: 1 },
          },
        },
        faults: [
          {
            name: "dual_guard",
            trigger: { rate_per_hour: 1e9, condition: "vibration > 5 AND pressure < 3" },
            effects: { vibration: { offset: 1 } },
          },
        ],
      }),
    );

    const engine = new FaultEngine();
    const rng = createSeededRNG(42);
    const bus = createEventBus();
    const asset = createTestAsset({
      lifecycleStage: "normal",
      members: new Map([
        ["vibration", { value: 6.0, timestamp: 0, quality: "good" }],
        ["pressure", { value: 2.2, timestamp: 0, quality: "good" }],
      ]),
      previousProcessValues: new Map([
        ["vibration", 6.0],
        ["pressure", 2.2],
      ]),
    });

    engine.evaluateFaults(asset, model, rng, bus);

    expect(asset.activeFaults.has("dual_guard")).toBe(true);
  });

  test("does not trigger AND condition fault when one clause fails", () => {
    const model = compileModel(
      createPumpModel({
        members: {
          vibration: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "mm/s",
            generator: { type: "noise", center: 2.5, stddev: 0.3 },
          },
          pressure: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "bar",
            generator: { type: "step", values: [2.0], interval: 1 },
          },
        },
        faults: [
          {
            name: "dual_guard",
            trigger: { rate_per_hour: 1e9, condition: "vibration > 5 AND pressure < 3" },
            effects: { vibration: { offset: 1 } },
          },
        ],
      }),
    );

    const engine = new FaultEngine();
    const rng = createSeededRNG(42);
    const bus = createEventBus();
    const asset = createTestAsset({
      lifecycleStage: "normal",
      members: new Map([
        ["vibration", { value: 6.0, timestamp: 0, quality: "good" }],
        ["pressure", { value: 3.5, timestamp: 0, quality: "good" }],
      ]),
      previousProcessValues: new Map([
        ["vibration", 6.0],
        ["pressure", 3.5],
      ]),
    });

    engine.evaluateFaults(asset, model, rng, bus);

    expect(asset.activeFaults.has("dual_guard")).toBe(false);
  });

  test("applies vibration spike effect", () => {
    const engine = new FaultEngine();
    const asset = createTestAsset({
      lifecycleStage: "normal",
      activeFaults: new Set(["cavitation"]),
    });

    const result = engine.applyFaultEffects(2.5, "vibration", asset, FAULT_MODEL);
    expect(result).toBeCloseTo(7.5);
  });

  test("applies string effect for status = faulted", () => {
    const engine = new FaultEngine();
    const asset = createTestAsset({
      lifecycleStage: "normal",
      activeFaults: new Set(["cavitation"]),
    });

    const result = engine.applyFaultEffects(1, "status", asset, FAULT_MODEL);
    expect(result).toBe("faulted");
  });

  test("duration_s auto-trigger applies effects for exactly N ticks", () => {
    const { engine, rng, bus, asset } = createFaultStack(6.0);

    const clearEvents: string[] = [];
    bus.on("fault:cleared", (evt) => {
      clearEvents.push(evt.fault);
    });

    let affectedTicks = 0;
    for (let i = 0; i < 8; i++) {
      asset.members.set("vibration", {
        value: i === 0 ? 6.0 : 1.0,
        timestamp: 0,
        quality: "good",
      });
      engine.evaluateFaults(asset, FAULT_MODEL, rng, bus);
      const value = engine.applyFaultEffects(1, "vibration", asset, FAULT_MODEL);
      if (value !== 1) affectedTicks++;
    }

    expect(affectedTicks).toBe(5);
    expect(asset.activeFaults.has("cavitation")).toBe(false);
    expect(clearEvents).toContain("cavitation");
  });

  test("lifecycle_stage restriction prevents fault from triggering in wrong stage", () => {
    const engine = new FaultEngine();
    const bus = createEventBus();
    const rng = createSeededRNG(42);

    const model = compileModel(
      createPumpModel({
        members: {
          vibration: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "mm/s",
            generator: { type: "noise", center: 2.5, stddev: 0.3 },
          },
        },
        faults: [
          {
            name: "wear",
            trigger: { rate_per_hour: 1e9, lifecycle_stage: "degraded" },
            effects: { vibration: { multiplier: 1.5 } },
          },
        ],
      }),
    );

    const normalAsset = createTestAsset({
      lifecycleStage: "normal",
      members: new Map([["vibration", { value: 5.0, timestamp: 0, quality: "good" }]]),
      previousProcessValues: new Map([["_tick_populated", 1]]),
    });
    engine.evaluateFaults(normalAsset, model, rng, bus);
    expect(normalAsset.activeFaults.has("wear")).toBe(false);

    const degradedAsset = createTestAsset({
      lifecycleStage: "degraded",
      members: new Map([["vibration", { value: 5.0, timestamp: 0, quality: "good" }]]),
      previousProcessValues: new Map([["_tick_populated", 1]]),
    });
    engine.evaluateFaults(degradedAsset, model, rng, bus);
    expect(degradedAsset.activeFaults.has("wear")).toBe(true);
  });

  test("recovery completion does not re-trigger fault in same evaluateFaults call", () => {
    const model = compileModel(
      createPumpModel({
        members: {
          vibration: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "mm/s",
            generator: { type: "noise", center: 2.5, stddev: 0.3 },
          },
        },
        faults: [
          {
            name: "cavitation",
            trigger: { rate_per_hour: 1e9 },
            effects: {
              vibration: { offset: 2.0, recovery_s: 3 },
            },
          },
        ],
      }),
    );

    const engine = new FaultEngine();
    const rng = createSeededRNG(42);
    const bus = createEventBus();
    const asset = createTestAsset({
      lifecycleStage: "normal",
      members: new Map([["vibration", { value: 2.5, timestamp: 0, quality: "good" }]]),
      previousProcessValues: new Map([["_tick_populated", 1]]),
    });

    engine.evaluateFaults(asset, model, rng, bus);
    expect(asset.activeFaults.has("cavitation")).toBe(true);

    engine.clearFault(asset, "cavitation", bus);
    expect(asset.activeFaults.has("cavitation")).toBe(false);

    const triggerEvents: string[] = [];
    bus.on("fault:triggered", (evt) => triggerEvents.push(evt.fault));

    engine.evaluateFaults(asset, model, rng, bus);
    engine.evaluateFaults(asset, model, rng, bus);
    engine.evaluateFaults(asset, model, rng, bus);

    expect(triggerEvents.filter((e) => e === "cavitation").length).toBe(0);
    expect(asset.activeFaults.has("cavitation")).toBe(false);
  });

  test("manual triggerFault during the fault's own recovery activates it again", () => {
    const model = compileModel(
      createPumpModel({
        members: FAULT_MODEL_INPUT.members,
        faults: [
          {
            name: "leak",
            trigger: { rate_per_hour: 0, condition: "vibration > 100" },
            effects: { vibration: { offset: 4, duration_s: 50, recovery_s: 10 } },
          },
        ],
      }),
    );
    const fault = model.faults?.[0];
    if (!fault) throw new Error("Expected leak fault in fixture model.");
    const { engine, rng, bus, asset } = createFaultStack(1);
    const triggered: string[] = [];
    bus.on("fault:triggered", (evt) => triggered.push(evt.fault));

    engine.triggerFault(asset, fault, bus);
    engine.clearFault(asset, "leak", bus);
    engine.evaluateFaults(asset, model, rng, bus, 2);
    expect(asset.activeFaults.has("leak")).toBe(false);

    expect(engine.triggerFault(asset, fault, bus)).toBe("triggered");
    expect(asset.activeFaults.has("leak")).toBe(true);
    expect(triggered).toEqual(["leak", "leak"]);

    engine.evaluateFaults(asset, model, rng, bus, 1);
    expect(asset.activeFaults.has("leak")).toBe(true);
    expect(engine.applyFaultEffects(1, "vibration", asset, model)).toBe(5);
    expect(engine.clearFault(asset, "leak", bus)).toBe(true);
  });

  test("manual triggerFault preserves duration_s for full N ticks", () => {
    const { engine, rng, bus, asset } = createFaultStack(1.0);
    const fault = FAULT_MODEL.faults?.[0];
    if (!fault) {
      throw new Error("Expected cavitation fault in fixture model.");
    }

    engine.triggerFault(asset, fault, bus);

    const affectedTicks = runFaultCycles(6, engine, asset, FAULT_MODEL, rng, bus);

    expect(affectedTicks).toBe(5);
    expect(asset.activeFaults.has("cavitation")).toBe(false);
  });
});

describe("FaultEngine random_faults switch", () => {
  const model = compileModel(
    createPumpModel({
      members: FAULT_MODEL_INPUT.members,
      faults: [
        { name: "random_trip", trigger: { rate_per_hour: 1e9 }, effects: { status: "tripped" } },
        {
          name: "cascade",
          trigger: { rate_per_hour: 1e9, condition: "vibration > 5" },
          effects: { vibration: { offset: 1 } },
        },
      ],
    }),
  );

  function runTicks(randomFaults: boolean | undefined) {
    const { engine, rng, bus } = createFaultStack(6);
    const asset = createTestAsset({
      lifecycleStage: "normal",
      members: new Map([["vibration", { value: 6, timestamp: 0, quality: "good" }]]),
      previousProcessValues: new Map([["_tick_populated", 1]]),
      randomFaults,
    });
    const fired = new Set<string>();
    bus.on("fault:triggered", (e) => fired.add(e.fault));
    for (let i = 0; i < 200; i++) engine.evaluateFaults(asset, model, rng, bus);
    return { engine, rng, bus, asset, fired };
  }

  test("fires unconditioned faults by default", () => {
    expect([...runTicks(undefined).fired].sort()).toEqual(["cascade", "random_trip"]);
  });

  test("false blocks unconditioned faults, keeps conditioned ones, and inject still works", () => {
    const { engine, bus, asset, fired } = runTicks(false);
    expect([...fired]).toEqual(["cascade"]);
    const randomTrip = model.faults?.find((f) => f.name === "random_trip");
    if (!randomTrip) throw new Error("Expected random_trip fault in test model.");
    engine.triggerFault(asset, randomTrip, bus);
    expect(asset.activeFaults.has("random_trip")).toBe(true);
  });
});
