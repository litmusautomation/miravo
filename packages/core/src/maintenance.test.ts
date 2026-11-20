import { describe, expect, test } from "bun:test";
import { type AssetModel, PersistedStateSchema } from "@miravo/shared";
import { createEngine } from "./engine.ts";
import type { EventBus } from "./event-bus.ts";
import { EventLog } from "./event-log.ts";
import { invokeMethod } from "./method-invoker.ts";
import { createStatePersistence } from "./state-persistence.ts";
import { TemplateRegistry } from "./template-registry.ts";
import { createBareSchedulerStack, createPumpModel } from "./test-fixtures.ts";

function createWearModel(maintenance?: { interval_hours: number; restores_to?: string }) {
  return {
    ...createPumpModel({
      members: {
        vibration: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "mm/s",
          generator: { type: "step", values: [2], interval: 1 },
        },
      },
      lifecycle: {
        stages: [
          { name: "new", duration_hours: [100, 100], effects: {} },
          { name: "worn", duration_hours: [100, 100], effects: { vibration: { multiplier: 2 } } },
          {
            name: "failing",
            duration_hours: [100, 100],
            effects: { vibration: { multiplier: 3 } },
          },
        ],
        ...(maintenance ? { maintenance } : {}),
      },
      faults: [
        {
          name: "seized",
          trigger: { rate_per_hour: 0 },
          effects: { vibration: { offset: 10 } },
        },
      ],
    }),
    methods: {
      Maintain: {
        runtime: { type: "reset-lifecycle" },
        output_arguments: { accepted: { data_type: "Boolean" } },
      },
      MaintainToWorn: {
        runtime: { type: "reset-lifecycle", stage: "worn", clear_faults: false },
        output_arguments: { accepted: { data_type: "Boolean" } },
      },
    },
  } satisfies AssetModel;
}

function createWornStack(startingHours: number, maintenance?: { interval_hours: number }) {
  const stack = createBareSchedulerStack();
  stack.runtime.registerModel(createWearModel(maintenance));
  const [asset] = stack.runtime.spawn("pump", 1, { startingHours });
  if (!asset) throw new Error("spawn returned no assets");
  const vibration = () => asset.members.get("vibration")?.value;
  const tick = (n: number) => {
    for (let i = 0; i < n; i++) stack.scheduler.tick();
  };
  return { ...stack, asset, vibration, tick };
}

function persistenceFor(stack: ReturnType<typeof createBareSchedulerStack>) {
  return createStatePersistence({
    factoryName: "maint",
    stateDir: "/nonexistent",
    runtime: stack.runtime,
    bus: stack.bus,
    templates: new TemplateRegistry(stack.runtime, stack.scheduler, stack.bus),
    getAdapters: () => [],
    restoreAdapter: async () => {},
  });
}

function captureMaintenance(bus: EventBus) {
  const events: Array<{
    assetId: string;
    from: string;
    to: string;
    operatingHours: number;
    reason: string;
  }> = [];
  bus.on("asset:maintenance", (evt) => events.push(evt));
  return events;
}

describe("maintenance resets lifecycle wear", () => {
  test("restores the first stage, restarts stage hours, and wear-dependent members recover", () => {
    const { runtime, lifecycle, bus, asset, vibration, tick } = createWornStack(250);
    tick(61);
    expect(asset.lifecycleStage).toBe("failing");
    expect(vibration()).toBeCloseTo(6, 6);

    expect(runtime.maintainAsset(asset.id, { reason: "manual" })).toBe(true);

    expect(asset.lifecycleStage).toBe("new");
    expect(asset.operatingHours).toBeGreaterThanOrEqual(250);
    tick(61);
    expect(vibration()).toBeCloseTo(2, 6);

    const model = runtime.getModel("pump");
    if (!model) throw new Error("model missing");
    lifecycle.advanceLifecycle(asset, model, 50, bus);
    expect(asset.lifecycleStage).toBe("new");
    lifecycle.advanceLifecycle(asset, model, 51, bus);
    expect(asset.lifecycleStage).toBe("worn");
  });

  test("emits asset:maintenance and records it in the event log", () => {
    const { runtime, bus, asset } = createWornStack(250);
    const log = new EventLog(bus);
    const events = captureMaintenance(bus);

    runtime.maintainAsset(asset.id, { reason: "manual" });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      assetId: asset.id,
      from: "failing",
      to: "new",
      reason: "manual",
    });
    expect(events[0]?.operatingHours).toBeCloseTo(250, 6);
    const logged = log.getEvents({ type: "asset:maintenance" }).events;
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ type: "asset:maintenance", from: "failing", to: "new" });
    log.close();
  });

  test("clears active faults by default and keeps them with clearFaults false", () => {
    const { runtime, bus, asset } = createWornStack(250);
    const cleared: string[] = [];
    bus.on("fault:cleared", (evt) => cleared.push(evt.fault));

    runtime.triggerFault(asset.id, "seized");
    runtime.maintainAsset(asset.id, { reason: "manual", clearFaults: false });
    expect([...asset.activeFaults]).toEqual(["seized"]);
    expect(cleared).toEqual([]);

    runtime.maintainAsset(asset.id, { reason: "manual" });
    expect(asset.activeFaults.size).toBe(0);
    expect(cleared).toEqual(["seized"]);
  });

  test("explicit stage restores to that stage; unknown stage changes nothing and emits nothing", () => {
    const { runtime, bus, asset } = createWornStack(250);
    const events = captureMaintenance(bus);

    expect(runtime.maintainAsset(asset.id, { reason: "manual", stage: "bogus" })).toBe(false);
    expect(asset.lifecycleStage).toBe("failing");
    expect(events).toHaveLength(0);

    expect(runtime.maintainAsset(asset.id, { reason: "manual", stage: "worn" })).toBe(true);
    expect(asset.lifecycleStage).toBe("worn");
    expect(events).toHaveLength(1);
  });
});

describe("Maintain method (reset-lifecycle)", () => {
  test("invokeMethod restores the lifecycle through the engine command path", async () => {
    const engine = createEngine({ factoryName: "maint", seed: 1, persistence: { enabled: false } });
    engine.runtime.registerModel(createWearModel());
    const [asset] = engine.runtime.spawn("pump", 1, { startingHours: 250 });
    if (!asset) throw new Error("spawn returned no assets");
    engine.runtime.triggerFault(asset.id, "seized");
    expect(asset.lifecycleStage).toBe("failing");

    const result = await engine.execute({
      type: "invokeMethod",
      assetId: asset.id,
      method: "Maintain",
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ outputs: { accepted: true } });
    expect(asset.lifecycleStage).toBe("new");
    expect(asset.activeFaults.size).toBe(0);
  });

  test("method-level stage and clear_faults are honored", () => {
    const { runtime, asset } = createWornStack(250);
    runtime.triggerFault(asset.id, "seized");

    const result = invokeMethod(asset.id, "MaintainToWorn", {}, runtime);

    expect(result.success).toBe(true);
    expect(asset.lifecycleStage).toBe("worn");
    expect([...asset.activeFaults]).toEqual(["seized"]);
  });
});

describe("scheduled preventive maintenance", () => {
  test("fires once per interval of operating hours, never at spawn, and wear recovers", () => {
    const { asset, bus, tick, vibration } = createWornStack(150, { interval_hours: 120 });
    const events = captureMaintenance(bus);

    tick(5);
    expect(events).toHaveLength(0);
    expect(asset.lifecycleStage).toBe("worn");

    asset.operatingHours = 269.5;
    tick(1);
    expect(events).toHaveLength(0);

    asset.operatingHours = 270.01;
    tick(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ from: "failing", to: "new", reason: "scheduled" });
    expect(asset.lifecycleStage).toBe("new");

    tick(61);
    expect(events).toHaveLength(1);
    expect(vibration()).toBeCloseTo(2, 6);

    asset.operatingHours = 270.01 + 119;
    tick(1);
    expect(events).toHaveLength(1);
    asset.operatingHours = 270.01 + 120.5;
    tick(1);
    expect(events).toHaveLength(2);
  });

  test("restores_to selects the target stage", () => {
    const stack = createBareSchedulerStack();
    const model = createWearModel({ interval_hours: 50, restores_to: "worn" });
    stack.runtime.registerModel(model);
    const [asset] = stack.runtime.spawn("pump", 1, { startingHours: 250 });
    if (!asset) throw new Error("spawn returned no assets");

    asset.operatingHours = 301;
    stack.scheduler.tick();

    expect(asset.lifecycleStage).toBe("worn");
  });

  test("a per-asset plan schedules maintenance on a model without one", () => {
    const stack = createBareSchedulerStack();
    stack.runtime.registerModel(createWearModel());
    const [asset] = stack.runtime.spawn("pump", 1, {
      startingHours: 250,
      maintenance: { interval_hours: 50, restores_to: "worn" },
    });
    if (!asset) throw new Error("spawn returned no assets");
    const events = captureMaintenance(stack.bus);

    asset.operatingHours = 299;
    stack.scheduler.tick();
    expect(events).toHaveLength(0);
    asset.operatingHours = 301;
    stack.scheduler.tick();

    expect(events).toHaveLength(1);
    expect(asset.lifecycleStage).toBe("worn");
  });

  test("a per-asset plan with an unknown restores_to stage is refused at spawn", () => {
    const stack = createBareSchedulerStack();
    stack.runtime.registerModel(createWearModel());

    expect(() =>
      stack.runtime.spawn("pump", 1, { maintenance: { interval_hours: 50, restores_to: "nope" } }),
    ).toThrow('maintenance restores_to "nope" is not a lifecycle stage');
  });
});

describe("maintenance persistence", () => {
  test("a maintained asset restores to the same stage with fresh stage hours and interval anchor", async () => {
    const stack1 = createBareSchedulerStack();
    stack1.runtime.registerModel(createWearModel({ interval_hours: 120 }));
    const [asset1] = stack1.runtime.spawn("pump", 1, { startingHours: 250 });
    if (!asset1) throw new Error("spawn returned no assets");
    stack1.runtime.maintainAsset(asset1.id, { reason: "manual" });

    const saved = PersistedStateSchema.parse(
      JSON.parse(JSON.stringify(await persistenceFor(stack1).serializeState())),
    );
    expect(saved.assets[0]?.lifecycleState).toEqual({
      stageStartHours: 250,
      lastMaintenanceHours: 250,
    });

    const stack2 = createBareSchedulerStack();
    const model = createWearModel({ interval_hours: 120 });
    stack2.runtime.registerModel(model);
    await persistenceFor(stack2).restore(saved);
    const asset2 = stack2.runtime.getAsset(asset1.id);
    const compiled = stack2.runtime.getModel("pump");
    if (!asset2 || !compiled) throw new Error("restore failed");

    expect(asset2.lifecycleStage).toBe("new");
    expect(asset2.operatingHours).toBe(250);
    stack2.lifecycle.advanceLifecycle(asset2, compiled, 99, stack2.bus);
    expect(asset2.lifecycleStage).toBe("new");
    stack2.lifecycle.advanceLifecycle(asset2, compiled, 2, stack2.bus);
    expect(asset2.lifecycleStage).toBe("worn");
    expect(stack2.lifecycle.isMaintenanceDue(asset2)).toBe(false);
  });
});

describe("per-asset maintenance persistence", () => {
  test("a template's per-asset plan survives a restore and keeps scheduling maintenance", async () => {
    const stack1 = createBareSchedulerStack();
    stack1.runtime.registerModel(createWearModel());
    const [asset1] = stack1.runtime.spawn("pump", 1, {
      startingHours: 250,
      maintenance: { interval_hours: 50, restores_to: "worn" },
    });
    if (!asset1) throw new Error("spawn returned no assets");
    const saved = PersistedStateSchema.parse(
      JSON.parse(JSON.stringify(await persistenceFor(stack1).serializeState())),
    );

    const stack2 = createBareSchedulerStack();
    stack2.runtime.registerModel(createWearModel());
    await persistenceFor(stack2).restore(saved);
    const asset2 = stack2.runtime.getAsset(asset1.id);
    if (!asset2) throw new Error("restore failed");
    asset2.operatingHours = 301;
    stack2.scheduler.tick();

    expect(asset2.lifecycleStage).toBe("worn");
  });
});

describe("lifecycle hours_member", () => {
  function createHoursStack(startingHours?: number) {
    const stack = createBareSchedulerStack();
    const base = createWearModel();
    stack.runtime.registerModel({
      ...base,
      members: {
        ...base.members,
        duty: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "step", values: [2], interval: 1 },
        },
        runtime_hours: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "h",
          generator: {
            type: "integrator",
            initial_value: 5,
            gain: 1,
            bias_rate: 0,
            min: 0,
            max: 1_000_000,
            wrap: false,
            wrap_at: null,
            input: { member: "duty" },
          },
        },
      },
      lifecycle: {
        stages: base.lifecycle?.stages ?? [],
        hours_member: "runtime_hours",
      },
    });
    const [asset] = stack.runtime.spawn(
      "pump",
      1,
      startingHours === undefined ? undefined : { startingHours },
    );
    if (!asset) throw new Error("spawn returned no assets");
    const hours = () => Number(asset.members.get("runtime_hours")?.value);
    return { ...stack, hours };
  }

  test("starts at starting_hours plus initial_value and keeps accumulating", () => {
    const fresh = createHoursStack();
    const aged = createHoursStack(4500);
    for (let i = 0; i < 11; i++) {
      fresh.scheduler.tick();
      aged.scheduler.tick();
    }
    expect(aged.hours() - fresh.hours()).toBe(4500);
    expect(fresh.hours()).toBeGreaterThan(5);
    expect(fresh.hours()).toBeLessThanOrEqual(30);
  });

  test("a restored asset resumes its hour meter from the persisted operating hours", () => {
    const stack = createHoursStack();
    const restored = stack.runtime.restoreAsset({
      id: "pump-restored",
      model: "pump",
      browsePath: ["area-a", "pump-restored"],
      parameters: {},
      lifecycleStage: "worn",
      operatingHours: 4600,
      activeFaults: [],
      observationState: {},
      faultState: {},
    });
    const hours = () => Number(restored.members.get("runtime_hours")?.value);
    for (let i = 0; i < 11; i++) stack.scheduler.tick();
    expect(hours() - stack.hours()).toBe(4600);
  });
});
