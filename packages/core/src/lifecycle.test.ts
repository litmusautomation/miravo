import { describe, expect, test } from "bun:test";
import { createEventBus } from "./event-bus.ts";
import { LifecycleEngine } from "./lifecycle.ts";
import { compileModel } from "./model-compiler.ts";
import { createSeededRNG } from "./rng.ts";
import { createPumpModel, createTestAsset, LIFECYCLE_PUMP_MEMBERS } from "./test-fixtures.ts";

const LIFECYCLE_MODEL_INPUT = createPumpModel({
  members: LIFECYCLE_PUMP_MEMBERS,
  lifecycle: {
    stages: [
      { name: "new", duration_hours: [100, 200], effects: {} },
      { name: "normal", duration_hours: [1000, 2000], effects: {} },
      {
        name: "degraded",
        duration_hours: [500, 1000],
        effects: { vibration: { multiplier: 1.5 } },
      },
      {
        name: "critical",
        duration_hours: [100, 200],
        effects: {
          vibration: { multiplier: 2.0, offset: 5 },
          flow: { multiplier: 0.7 },
        },
      },
    ],
  },
});

const LIFECYCLE_MODEL = compileModel(LIFECYCLE_MODEL_INPUT);

function createInitializedLifecycle() {
  const engine = new LifecycleEngine();
  const bus = createEventBus();
  const asset = createTestAsset();
  engine.initializeAsset(asset, LIFECYCLE_MODEL_INPUT.lifecycle, createSeededRNG(42));
  return { engine, bus, asset: asset };
}

describe("LifecycleEngine", () => {
  test("running_member uses the previous Boolean value to freeze operating hours while stopped", () => {
    const model = compileModel(
      createPumpModel({
        members: {
          ...LIFECYCLE_PUMP_MEMBERS,
          running: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
        },
        lifecycle: {
          running_member: "running",
          stages: [{ name: "new", duration_hours: [100, 100], effects: {} }],
        },
      }),
    );
    const engine = new LifecycleEngine();
    const bus = createEventBus();
    const asset = createTestAsset({
      members: new Map([["running", { value: true, timestamp: 0, quality: "good" }]]),
      previousProcessValues: new Map([["running", false]]),
    });
    engine.initializeAsset(asset, model.lifecycle, createSeededRNG(42));
    for (let i = 0; i < 10; i++) engine.advanceLifecycle(asset, model, 1 / 3600, bus);
    expect(asset.operatingHours).toBe(0);
    asset.previousProcessValues.set("running", true);
    asset.members.set("running", { value: false, timestamp: 10, quality: "bad" });
    for (let i = 0; i < 10; i++) engine.advanceLifecycle(asset, model, 1 / 3600, bus);
    expect(asset.operatingHours).toBeCloseTo(10 / 3600, 12);
    asset.previousProcessValues.set("running", false);
    for (let i = 0; i < 10; i++) engine.advanceLifecycle(asset, model, 1 / 3600, bus);
    expect(asset.operatingHours).toBeCloseTo(10 / 3600, 12);
    asset.previousProcessValues.delete("running");
    asset.members.set("running", { value: true, timestamp: 30, quality: "bad" });
    engine.advanceLifecycle(asset, model, 1, bus);
    expect(asset.operatingHours).toBeCloseTo(10 / 3600, 12);
  });

  test("lifecycle effect transition settles in 60 simulated seconds, not 60 evaluations", () => {
    const model = compileModel(
      createPumpModel({
        members: LIFECYCLE_PUMP_MEMBERS,
        lifecycle: {
          stages: [
            { name: "new", duration_hours: [1 / 3600, 1 / 3600], effects: {} },
            { name: "worn", duration_hours: [100, 100], effects: { vibration: { multiplier: 2 } } },
          ],
        },
      }),
    );
    const engine = new LifecycleEngine();
    const asset = createTestAsset();
    const bus = createEventBus();
    engine.initializeAsset(asset, model.lifecycle, createSeededRNG(42));
    engine.advanceLifecycle(asset, model, 1 / 3600, bus);
    expect(engine.applyLifecycleEffects(10, "vibration", asset, model)).toBe(10);
    for (let i = 0; i < 60; i++) engine.advanceLifecycle(asset, model, 0.5 / 3600, bus);
    expect(engine.applyLifecycleEffects(10, "vibration", asset, model)).toBeCloseTo(15, 12);
    for (let i = 0; i < 60; i++) engine.advanceLifecycle(asset, model, 0.5 / 3600, bus);
    expect(engine.applyLifecycleEffects(10, "vibration", asset, model)).toBe(20);
  });

  test("advances through stages and emits events", () => {
    const { engine, bus, asset } = createInitializedLifecycle();

    const events: Array<{ from: string; to: string }> = [];
    bus.on("lifecycle:changed", (evt) => {
      events.push({ from: evt.from, to: evt.to });
    });

    for (let i = 0; i < 250; i++) {
      engine.advanceLifecycle(asset, LIFECYCLE_MODEL, 1, bus);
    }

    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0]?.from).toBe("new");
    expect(events[0]?.to).toBe("normal");
  });

  test("applies vibration multiplier 1.5 in degraded stage", () => {
    const engine = new LifecycleEngine();
    const asset = createTestAsset({ lifecycleStage: "degraded" });

    const result = engine.applyLifecycleEffects(2.5, "vibration", asset, LIFECYCLE_MODEL);
    expect(result).toBeCloseTo(3.75);
  });

  test("applies multiplier then offset in critical stage for vibration", () => {
    const engine = new LifecycleEngine();
    const asset = createTestAsset({ lifecycleStage: "critical" });

    const result = engine.applyLifecycleEffects(2.5, "vibration", asset, LIFECYCLE_MODEL);
    expect(result).toBeCloseTo(10);
  });

  test("large elapsed time can skip multiple stages in one call", () => {
    const { engine, bus, asset } = createInitializedLifecycle();

    const transitions: Array<{ from: string; to: string }> = [];
    bus.on("lifecycle:changed", (evt) => {
      transitions.push({ from: evt.from, to: evt.to });
    });

    engine.advanceLifecycle(asset, LIFECYCLE_MODEL, 2500, bus);

    expect(transitions.length).toBeGreaterThanOrEqual(2);
    expect(transitions[0]?.from).toBe("new");
    expect(transitions[0]?.to).toBe("normal");
    expect(transitions[1]?.from).toBe("normal");
    expect(transitions[1]?.to).toBe("degraded");
  });

  test("does not go past the last stage", () => {
    const { engine, bus, asset } = createInitializedLifecycle();

    engine.advanceLifecycle(asset, LIFECYCLE_MODEL, 100000, bus);

    expect(asset.lifecycleStage).toBe("critical");
  });
});
