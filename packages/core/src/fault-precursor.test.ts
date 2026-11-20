import { describe, expect, test } from "bun:test";
import { type AssetModel, PersistedAssetSchema } from "@miravo/shared";
import { createEngine } from "./engine.ts";
import { createEventBus } from "./event-bus.ts";
import { FaultEngine } from "./fault-engine.ts";
import { invokeMethod } from "./method-invoker.ts";
import { compileModel } from "./model-compiler.ts";
import { createSeededRNG } from "./rng.ts";
import {
  createBareSchedulerStack,
  createPumpModel,
  createSchedulerStack,
  createTestAsset,
} from "./test-fixtures.ts";

const VIBRATION_MEMBER: AssetModel["members"][string] = {
  kind: "variable",
  data_type: "Double",
  access: "read",
  unit: "mm/s",
  generator: { type: "step", values: [100], interval: 1 },
};

const PRECURSOR = {
  duration_s: 10,
  effects: { vibration: { multiplier: 1.5, offset: 10 } },
} as const;

function precursorModel(faultEffect: Record<string, unknown> = { offset: 80, duration_s: 5 }) {
  return compileModel(
    createPumpModel({
      members: { vibration: VIBRATION_MEMBER },
      faults: [
        {
          name: "bearing",
          trigger: { rate_per_hour: 1e9, condition: "vibration > 5" },
          effects: { vibration: faultEffect },
          precursor: PRECURSOR,
        },
      ],
    }),
  );
}

function createStack(model = precursorModel()) {
  const engine = new FaultEngine();
  const bus = createEventBus();
  const asset = createTestAsset({
    members: new Map([["vibration", { value: 6, timestamp: 0, quality: "good" }]]),
    previousProcessValues: new Map([["_tick_populated", 1]]),
  });
  const triggered: string[] = [];
  bus.on("fault:triggered", (evt) => triggered.push(evt.fault));
  const rng = createSeededRNG(7);
  const step = () => {
    engine.evaluateFaults(asset, model, rng, bus, 1);
    return engine.applyFaultEffects(100, "vibration", asset, model);
  };
  return { engine, bus, asset, model, triggered, step, rng };
}

describe("fault precursor phase", () => {
  test("ramps the member linearly over duration_s, then activates exactly at the end", () => {
    const { asset, triggered, step } = createStack();

    expect(step()).toBe(100);
    for (let elapsed = 1; elapsed <= 9; elapsed++) {
      const weight = elapsed / 10;
      expect(step()).toBeCloseTo(100 * (1 + 0.5 * weight) + 10 * weight, 9);
      expect(triggered).toHaveLength(0);
      expect(asset.activeFaults.size).toBe(0);
    }

    expect(step()).toBe(180);
    expect(triggered).toEqual(["bearing"]);
    expect([...asset.activeFaults]).toEqual(["bearing"]);
  });

  test("hands off continuously to the fault when the fault effect has onset_s", () => {
    const { step } = createStack(precursorModel({ offset: 80, onset_s: 10, duration_s: 100 }));
    const values: number[] = [];
    for (let i = 0; i < 22; i++) values.push(step() as number);

    for (let i = 1; i < values.length; i++) {
      expect(values[i] as number).toBeGreaterThanOrEqual((values[i - 1] as number) - 1e-9);
    }
    expect(values[10]).toBeCloseTo(160, 9);
    expect(values[15]).toBeCloseTo(100 * 1.25 + 5 + 40, 9);
    expect(values[21]).toBeCloseTo(180, 9);
  });

  test("consumes no RNG draws while the precursor runs", () => {
    const { engine, bus, asset, model } = createStack();
    const real = createSeededRNG(7);
    let draws = 0;
    const rng = {
      ...real,
      next: () => {
        draws++;
        return real.next();
      },
    };

    engine.evaluateFaults(asset, model, rng, bus, 1);
    expect(draws).toBe(1);
    for (let i = 0; i < 9; i++) engine.evaluateFaults(asset, model, rng, bus, 1);
    expect(draws).toBe(1);
  });

  test("manual trigger skips the precursor, and promotes a fault already in its precursor", () => {
    const fresh = createStack();
    const fault = fresh.model.faults?.[0];
    if (!fault) throw new Error("fault missing");
    fresh.engine.triggerFault(fresh.asset, fault, fresh.bus);
    expect(fresh.triggered).toEqual(["bearing"]);
    expect([...fresh.asset.activeFaults]).toEqual(["bearing"]);

    const mid = createStack();
    for (let i = 0; i < 5; i++) mid.step();
    expect(mid.triggered).toHaveLength(0);
    mid.engine.triggerFault(mid.asset, fault, mid.bus);
    expect(mid.triggered).toEqual(["bearing"]);
    expect([...mid.asset.activeFaults]).toEqual(["bearing"]);
  });

  test("cancelPrecursors and clearFault abort a running precursor silently", () => {
    for (const cancel of ["cancelPrecursors", "clearFault"] as const) {
      const { engine, bus, asset, triggered, step } = createStack();
      const cleared: string[] = [];
      bus.on("fault:cleared", (evt) => cleared.push(evt.fault));
      for (let i = 0; i < 5; i++) step();
      expect(step()).toBeGreaterThan(100);

      if (cancel === "cancelPrecursors") engine.cancelPrecursors(asset);
      else engine.clearFault(asset, "bearing", bus);
      asset.members.set("vibration", { value: 0, timestamp: 1, quality: "good" });

      for (let i = 0; i < 15; i++) expect(step()).toBe(100);
      expect(triggered).toHaveLength(0);
      expect(cleared).toHaveLength(0);
      expect(asset.activeFaults.size).toBe(0);
    }
  });

  test("precursor phase survives serialize and restore and activates on schedule", () => {
    const original = createStack();
    for (let i = 0; i < 5; i++) original.step();

    const saved = JSON.parse(
      JSON.stringify(original.engine.serializeFaultStates(original.asset.id)),
    );
    expect(PersistedAssetSchema.shape.faultState.parse(saved)["bearing"]).toMatchObject({
      precursor: true,
      precursorElapsed: 4,
    });

    const restored = createStack();
    restored.engine.restoreFaultState(restored.asset, restored.model, saved);
    expect(restored.asset.activeFaults.size).toBe(0);
    expect(
      restored.engine.applyFaultEffects(100, "vibration", restored.asset, restored.model),
    ).toBe(100 * (1 + 0.5 * 0.4) + 10 * 0.4);

    for (let i = 0; i < 5; i++) restored.step();
    expect(restored.triggered).toHaveLength(0);
    expect(restored.step()).toBe(180);
    expect(restored.triggered).toEqual(["bearing"]);
  });

  test("a restored precursor for a fault whose model dropped the precursor is discarded", () => {
    const { engine, asset } = createStack();
    const withoutPrecursor = compileModel(
      createPumpModel({
        members: { vibration: VIBRATION_MEMBER },
        faults: [
          {
            name: "bearing",
            trigger: { rate_per_hour: 0 },
            effects: { vibration: { offset: 80, duration_s: 5 } },
          },
        ],
      }),
    );
    engine.restoreFaultState(asset, withoutPrecursor, {
      bearing: {
        remaining: 0,
        pendingSample: false,
        elapsed: 0,
        recovering: false,
        recoveryElapsed: 0,
        recoverySeconds: 0,
        precursor: true,
        precursorElapsed: 4,
      },
    });
    expect(asset.activeFaults.size).toBe(0);
    expect(engine.applyFaultEffects(100, "vibration", asset, withoutPrecursor)).toBe(100);
  });
});

describe("manual gradual fault through engine commands", () => {
  test("ramps before activation, ignores a repeated gradual trigger, and clears mid-ramp", async () => {
    const engine = createEngine({
      factoryName: "gradual-test",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });
    engine.runtime.registerModel(
      createPumpModel({
        members: {
          vibration: VIBRATION_MEMBER,
          fault_active: {
            kind: "variable",
            data_type: "Boolean",
            access: "read",
            binding: { type: "fault-active" },
          },
        },
        faults: [
          {
            name: "bearing",
            trigger: { rate_per_hour: 0 },
            effects: { vibration: { offset: 80, duration_s: 5 } },
            precursor: PRECURSOR,
          },
        ],
      }),
    );
    const [asset] = engine.runtime.spawn("pump", 1);
    if (!asset) throw new Error("asset missing");
    const events: string[] = [];
    engine.bus.on("fault:triggered", (event) => events.push(event.fault));
    const command = {
      type: "triggerFault",
      assetId: asset.id,
      fault: "bearing",
      gradual: true,
    } as const;

    expect((await engine.execute(command)).success).toBe(true);
    expect(asset.members.get("vibration")?.value).toBe(100);
    expect(asset.members.get("fault_active")?.value).toBe(false);
    expect(events).toEqual([]);
    for (let elapsed = 1; elapsed < 10; elapsed++) {
      engine.scheduler.tick();
      expect(asset.members.get("vibration")?.value).toBeCloseTo(100 + 6 * elapsed, 9);
      expect(asset.members.get("fault_active")?.value).toBe(false);
      expect(events).toEqual([]);
      if (elapsed === 4) {
        const repeated = await engine.execute(command);
        expect(repeated.success).toBe(true);
        expect(repeated.message).toContain("already running");
        expect(asset.members.get("vibration")?.value).toBeCloseTo(124, 9);
      }
    }
    engine.scheduler.tick();
    expect(asset.members.get("vibration")?.value).toBe(180);
    expect(asset.members.get("fault_active")?.value).toBe(true);
    expect(events).toEqual(["bearing"]);
    for (let i = 0; i < 5; i++) engine.scheduler.tick();
    expect(asset.members.get("fault_active")?.value).toBe(false);

    expect((await engine.execute(command)).success).toBe(true);
    for (let i = 0; i < 4; i++) engine.scheduler.tick();
    expect(asset.members.get("vibration")?.value).toBeCloseTo(124, 9);
    const cleared = await engine.execute({
      type: "clearFault",
      assetId: asset.id,
      fault: "bearing",
    });
    expect(cleared.success).toBe(true);
    expect(asset.members.get("vibration")?.value).toBe(100);
    for (let i = 0; i < 12; i++) engine.scheduler.tick();
    expect(asset.members.get("vibration")?.value).toBe(100);
    expect(asset.members.get("fault_active")?.value).toBe(false);
    expect(events).toEqual(["bearing"]);
  });
});

describe("fault precursor through the scheduler", () => {
  test("member drifts for duration_s with no fault event, then the fault event fires", () => {
    const stack = createSchedulerStack({
      model: {
        members: { vibration: VIBRATION_MEMBER },
        faults: [
          {
            name: "bearing",
            trigger: { rate_per_hour: 1e9, condition: "vibration > 5" },
            effects: { vibration: { offset: 80, duration_s: 600 } },
            precursor: PRECURSOR,
          },
        ],
      },
    });
    const asset = stack.runtime.getAsset("pump-001");
    if (!asset) throw new Error("asset missing");
    const events: string[] = [];
    stack.bus.on("fault:triggered", (evt) => events.push(evt.fault));
    const readings: number[] = [];
    for (let i = 0; i < 14; i++) {
      stack.scheduler.tick();
      readings.push(asset.members.get("vibration")?.value as number);
      if (events.length === 0) expect(asset.activeFaults.size).toBe(0);
    }

    const firstElevated = readings.findIndex((value) => value > 100.001);
    const activation = readings.findIndex((value) => value >= 179);
    expect(firstElevated).toBeGreaterThanOrEqual(0);
    expect(activation).toBeGreaterThan(firstElevated + 5);
    expect(events).toEqual(["bearing"]);
  });
});

describe("resetting a fault precursor", () => {
  for (const [reset, gradual] of [
    ["ResetFault method", false],
    ["ResetFault method", true],
    ["maintenance", false],
    ["maintenance", true],
  ] as const) {
    test(`${reset} cancels a ${gradual ? "manually started" : "randomly triggered"} precursor so the fault does not activate on the old schedule`, () => {
      const stack = createBareSchedulerStack();
      stack.runtime.registerModel({
        ...createPumpModel({
          members: { vibration: VIBRATION_MEMBER },
          faults: [
            {
              name: "bearing",
              trigger: { rate_per_hour: 1e9, condition: "vibration > 5" },
              effects: { vibration: { offset: 80, duration_s: 600 } },
              precursor: PRECURSOR,
            },
          ],
        }),
        methods: {
          ResetFault: {
            runtime: { type: "clear-faults" },
            output_arguments: { accepted: { data_type: "Boolean" } },
          },
        },
      });
      const [asset] = stack.runtime.spawn("pump", 1);
      if (!asset) throw new Error("spawn returned no assets");
      const events: string[] = [];
      stack.bus.on("fault:triggered", (evt) => events.push(evt.fault));
      const tick = (n: number) => {
        for (let i = 0; i < n; i++) stack.scheduler.tick();
      };

      if (gradual) stack.runtime.triggerFault(asset.id, "bearing", true);
      tick(7);
      expect(events).toHaveLength(0);
      if (reset === "ResetFault method") {
        expect(invokeMethod(asset.id, "ResetFault", {}, stack.runtime).success).toBe(true);
      } else {
        expect(stack.runtime.maintainAsset(asset.id, { reason: "manual" })).toBe(true);
      }

      tick(8);
      expect(events).toHaveLength(0);
      tick(5);
      expect(events).toEqual(["bearing"]);
    });
  }
});
