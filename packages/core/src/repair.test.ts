import { expect, test } from "bun:test";
import { PersistedStateSchema } from "@miravo/shared";
import { EventLog } from "./event-log.ts";
import { Scheduler } from "./scheduler.ts";
import { createStatePersistence } from "./state-persistence.ts";
import { TemplateRegistry } from "./template-registry.ts";
import { createBareSchedulerStack, createPumpModel } from "./test-fixtures.ts";

function stack({
  automatic = false,
  wornMultiplier = 1,
  duration,
}: {
  automatic?: boolean;
  wornMultiplier?: number;
  duration?: number;
} = {}) {
  const s = createBareSchedulerStack();
  s.runtime.registerModel(
    createPumpModel({
      members: {
        running: { kind: "variable", data_type: "Boolean", access: "readwrite", default: false },
        flow: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "step", values: [10], interval: 1 },
        },
      },
      lifecycle: {
        running_member: "running",
        stages: [
          { name: "new", duration_hours: [10, 10], effects: {} },
          {
            name: "worn",
            duration_hours: [5, 5],
            effects: { flow: { multiplier: wornMultiplier } },
          },
        ],
      },
      faults: ["seized", "blocked", "toString"].map((name) => ({
        name,
        trigger: {
          lifecycle_stage: "worn",
          rate_per_hour: automatic && name === "seized" ? 360000 : 0,
        },
        effects: { flow: { multiplier: 0, ...(duration && { duration_s: duration }) } },
      })),
    }),
  );
  const persistence = createStatePersistence({
    factoryName: "repair",
    stateDir: "/nonexistent",
    runtime: s.runtime,
    bus: s.bus,
    templates: new TemplateRegistry(s.runtime, s.scheduler, s.bus),
    getAdapters: () => [],
    restoreAdapter: async () => {},
  });
  return { ...s, persistence };
}

test("spawn rejects service plans that could never match a stage or trip", () => {
  const { runtime } = stack();
  expect(() =>
    runtime.spawn("pump", 1, { maintenance: { repair_after_s: { jammed: 60 } } }),
  ).toThrow('repair_after_s "jammed" is not a model fault');
  expect(() =>
    runtime.spawn("pump", 1, { maintenance: { after_stage_hours: { broken: 1 } } }),
  ).toThrow('after_stage_hours "broken" is not a lifecycle stage');
});

for (const automatic of [false, true]) {
  for (const steps of [[1], [0.5, 1], Array<number>(10).fill(0.1)]) {
    test(`${automatic ? "automatic" : "manual"} one-second repair holds flow at zero for steps ${steps.join(", ")}`, () => {
      const { runtime, scheduler } = stack({ automatic });
      const [pump] = runtime.spawn("pump", 1, {
        startingHours: 12,
        maintenance: { repair_after_s: { seized: 1 } },
      });
      if (!pump) throw new Error("Spawn the worn pump.");
      const sample = () => {
        scheduler.tick();
        return pump.members.get("flow")?.value;
      };
      expect(sample()).toBe(10);
      if (!automatic) runtime.triggerFault(pump.id, "seized");
      for (const step of steps) {
        scheduler.setTimeMultiplier(step);
        expect(sample()).toBe(0);
        expect(pump.activeFaults.has("seized")).toBe(true);
      }
      expect(sample()).toBe(10);
      expect(pump.activeFaults.size).toBe(0);
    });
  }
}

test("a two-hour repair releases on the first five-second step after 36,000 fractional steps", async () => {
  const first = stack();
  const [pump] = first.runtime.spawn("pump", 1, {
    maintenance: { repair_after_s: { seized: 7200 } },
  });
  if (!pump) throw new Error("Spawn the pump.");
  first.runtime.triggerFault(pump.id, "seized");
  first.scheduler.setTimeMultiplier(0.2);
  for (let i = 0; i < 36000; i++) first.scheduler.tick();
  expect(pump.members.get("flow")?.value).toBe(0);

  const saved = PersistedStateSchema.parse(await first.persistence.serializeState());
  const resumed = stack();
  await resumed.persistence.restore(saved);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 5, maxStepS: 5 },
    resumed.runtime,
    resumed.graph,
    resumed.lifecycle,
    resumed.faults,
    resumed.bus,
  );
  scheduler.tick();
  expect(resumed.runtime.getAsset(pump.id)?.members.get("flow")?.value).toBe(10);
});

test("a stopped asset resumes its full repair clock across restart with shorter steps", async () => {
  const first = stack();
  const id = "cell-pump";
  first.runtime.spawn("pump", 1, {
    assetName: id,
    startingHours: 12,
    maintenance: { repair_after_s: { seized: 4 } },
  });
  first.runtime.triggerFault(id, "seized");
  for (let second = 1; second <= 2; second++) {
    first.scheduler.tick();
    expect(first.runtime.getAsset(id)?.members.get("flow")?.value).toBe(0);
  }
  const saved = PersistedStateSchema.parse(await first.persistence.serializeState());
  const resumed = stack();
  await resumed.persistence.restore(saved);
  const log = new EventLog(resumed.bus);
  const asset = resumed.runtime.getAsset(id);
  resumed.scheduler.setTimeMultiplier(0.5);
  for (let step = 0; step < 4; step++) {
    resumed.scheduler.tick();
    expect(asset?.members.get("flow")?.value).toBe(0);
    expect(asset?.activeFaults.has("seized")).toBe(true);
  }
  resumed.scheduler.tick();
  expect(asset?.activeFaults.size).toBe(0);
  expect(asset?.members.get("flow")?.value).toBe(10);
  expect(asset?.operatingHours).toBe(12);
  expect(asset?.lifecycleStage).toBe("new");
  resumed.scheduler.tick();
  expect(log.getEvents({ type: "asset:maintenance" }).events).toMatchObject([
    { assetId: id, from: "worn", to: "new", operatingHours: 12, reason: "scheduled" },
  ]);
  expect(log.getEvents({ type: "fault:cleared" }).events).toMatchObject([
    { assetId: id, fault: "seized" },
  ]);
  log.close();
});

for (const duration of [0.05, 0.1, 0.25]) {
  test(`a 0.1s repair competes with ${duration}s expiry before a longer step`, () => {
    const { runtime, scheduler } = stack({ duration });
    const [pump] = runtime.spawn("pump", 1, {
      startingHours: 12,
      maintenance: { repair_after_s: { seized: 0.1 } },
    });
    if (!pump) throw new Error("Spawn the worn pump.");
    runtime.triggerFault(pump.id, "seized");
    scheduler.setTimeMultiplier(0.1);
    scheduler.tick();
    expect(pump.activeFaults.has("seized")).toBe(true);
    scheduler.setTimeMultiplier(1);
    scheduler.tick();
    expect(pump.activeFaults.size).toBe(0);
    expect(pump.lifecycleStage).toBe(duration <= 0.1 ? "worn" : "new");
  });
}

test("simultaneous repairs restore wear once and preserve its recovery ramp", () => {
  const { runtime, scheduler, bus } = stack({ wornMultiplier: 0.5 });
  const [pump] = runtime.spawn("pump", 1, {
    startingHours: 12,
    maintenance: { repair_after_s: { seized: 1, blocked: 1 } },
  });
  if (!pump) throw new Error("Spawn the worn pump.");
  const services: string[] = [];
  bus.on("asset:maintenance", ({ from }) => services.push(from));
  runtime.triggerFault(pump.id, "seized");
  runtime.triggerFault(pump.id, "blocked");
  scheduler.tick();
  scheduler.tick();
  expect(services).toEqual(["worn"]);
  expect(pump.activeFaults.size).toBe(0);
  expect(pump.members.get("flow")?.value).toBe(5);
});

test("an unplanned fault named toString does not defer preventive service", () => {
  const { runtime, scheduler } = stack();
  const [pump] = runtime.spawn("pump", 1, {
    startingHours: 12,
    maintenance: { after_stage_hours: { worn: 1 }, repair_after_s: { seized: 4 } },
  });
  if (!pump) throw new Error("Spawn the worn pump.");
  runtime.triggerFault(pump.id, "toString");
  scheduler.tick();
  expect(pump.lifecycleStage).toBe("new");
  expect(pump.activeFaults.size).toBe(0);
});

test("a stage inspection deferred by a temporary fault runs after expiry", () => {
  const { runtime, scheduler, bus } = stack({ duration: 0.5 });
  const [pump] = runtime.spawn("pump", 1, {
    startingHours: 9.9998,
    maintenance: { after_stage_hours: { new: 10 }, repair_after_s: { seized: 4 } },
  });
  if (!pump) throw new Error("Spawn the pump.");
  const events: string[] = [];
  bus.on("fault:cleared", ({ fault }) => events.push(`cleared:${fault}`));
  bus.on("asset:maintenance", ({ reason }) => events.push(`service:${reason}`));
  runtime.setMemberValue(pump.id, "running", true);
  runtime.triggerFault(pump.id, "seized");
  scheduler.tick();
  expect(pump.operatingHours).toBeGreaterThan(10);
  expect(events).toEqual([]);
  scheduler.tick();
  scheduler.tick();
  expect(events).toEqual(["cleared:seized", "service:scheduled"]);
  expect(pump.lifecycleStage).toBe("new");
});

for (const deadline of [9.9999, 10, 10.0001]) {
  test(`stage service at ${deadline}h competes with the 10h transition`, () => {
    const { runtime, scheduler, bus } = stack();
    const [pump] = runtime.spawn("pump", 1, {
      startingHours: 9.9998,
      maintenance: { after_stage_hours: { new: deadline } },
    });
    if (!pump) throw new Error("Spawn the pump.");
    const events: string[] = [];
    bus.on("asset:maintenance", ({ from }) => events.push(`service:${from}`));
    bus.on("lifecycle:changed", ({ to }) => events.push(`stage:${to}`));
    runtime.setMemberValue(pump.id, "running", true);
    scheduler.tick();
    scheduler.tick();
    expect(events).toEqual(deadline <= 10 ? ["service:new"] : ["stage:worn"]);
  });
}

test("stage service counts running hours, but a due inspection cannot shorten a repair", () => {
  const { runtime, scheduler } = stack();
  const [pump] = runtime.spawn("pump", 1, {
    startingHours: 10,
    maintenance: { after_stage_hours: { worn: 1.5 / 3600 }, repair_after_s: { seized: 4 } },
  });
  if (!pump) throw new Error("Spawn the worn pump.");
  scheduler.tick();
  scheduler.tick();
  expect(pump.lifecycleStage).toBe("worn");
  runtime.setMemberValue(pump.id, "running", true);
  scheduler.tick();
  scheduler.tick();
  scheduler.tick();
  expect(pump.lifecycleStage).toBe("new");
  runtime.maintainAsset(pump.id, { reason: "manual", stage: "worn" });
  runtime.triggerFault(pump.id, "seized");
  scheduler.tick();
  scheduler.tick();
  scheduler.tick();
  scheduler.tick();
  expect(pump.activeFaults.has("seized")).toBe(true);
  runtime.triggerFault(pump.id, "blocked");
  scheduler.tick();
  expect([...pump.activeFaults]).toEqual(["blocked"]);
  expect(pump.members.get("flow")?.value).toBe(0);
});
