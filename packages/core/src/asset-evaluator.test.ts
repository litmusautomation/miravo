import { expect, test } from "bun:test";
import type { ObservationEffectConfig } from "@miravo/shared";
import { createBareSchedulerStack, createPumpModel } from "./test-fixtures.ts";

function feeder(gap = false, permit = 1) {
  const { runtime, scheduler, bus } = createBareSchedulerStack();
  runtime.registerModel(
    createPumpModel({
      members: {
        permit: { kind: "variable", data_type: "Double", access: "readwrite", default: permit },
        power: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          default: 0,
          generator: { type: "expression", expression: "1 / permit", min: null, max: null },
          observation_effects: gap ? [{ type: "gap", probability: 1, duration: 2 }] : [],
        },
        prior_power: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "expression", expression: "$prev.power", min: null, max: null },
        },
        powered: {
          kind: "variable",
          data_type: "Boolean",
          access: "read",
          binding: { type: "threshold", member: "power", operator: ">", threshold: 0.5 },
        },
      },
    }),
  );
  const [asset] = runtime.spawn("pump", 1);
  if (!asset) throw new Error("Spawn the feeder.");
  const sample = () => {
    scheduler.tick();
    return asset.members.get("power");
  };
  const powered = () => asset.members.get("powered");
  return { runtime, scheduler, asset, sample, powered, bus };
}

test("a failed startup reading is unavailable to $prev until a good tick completes", () => {
  const { runtime, asset, sample } = feeder(false, 0);
  expect(asset.members.get("power")?.quality).toBe("bad");
  runtime.setMemberValue(asset.id, "permit", 2);
  expect(sample()).toMatchObject({ value: 0.5, quality: "good" });
  expect(asset.members.get("prior_power")?.quality).toBe("bad");
  sample();
  expect(asset.members.get("prior_power")).toMatchObject({ value: 0.5, quality: "good" });
});

test("an asset failure invalidates process history until each source recovers", () => {
  const { asset, sample, bus } = feeder();
  asset.members.set("line_speed", { value: 12, timestamp: 0, quality: "good" });
  sample();
  expect(asset.previousProcessValues.get("line_speed")).toBe(12);
  expect(asset.previousProcessValues.get("power")).toBe(1);

  bus.on("lifecycle:changed", () => {
    throw new Error("Lifecycle listener failed");
  });
  asset.operatingHours = 201;
  expect(sample()?.quality).toBe("bad");
  expect(asset.previousProcessValues.size).toBe(0);

  expect(sample()?.quality).toBe("good");
  expect(asset.members.get("prior_power")?.quality).toBe("bad");
  expect(asset.previousProcessValues.has("line_speed")).toBe(false);
});

function resetPump(effect?: ObservationEffectConfig) {
  const { runtime, scheduler } = createBareSchedulerStack();
  const reading = { kind: "variable", data_type: "Double", access: "read" } as const;
  runtime.registerModel(
    createPumpModel({
      members: {
        target: { ...reading, access: "readwrite", default: 1 },
        speed: {
          ...reading,
          default: 1,
          generator: { type: "expression", expression: "$prev.target", min: null, max: null },
        },
        pressure: {
          ...reading,
          observation_effects: effect ? [effect] : [],
          generator: {
            type: "first-order-lag",
            input: { previous_member: "speed" },
            initial_value: "1500 / $param.rated_rpm",
            tau: 10,
            gain: 1,
            bias: 0,
            min: null,
            max: null,
          },
        },
      },
      faults: [
        {
          name: "sensor",
          trigger: { rate_per_hour: 1e9 },
          effects: { pressure: { quality: "uncertain" } },
        },
      ],
    }),
  );
  const [asset] = runtime.spawn("pump", 1);
  if (!asset) throw new Error("Spawn the pump.");
  return { runtime, scheduler, asset };
}

test("a reset before tick one preserves command and prior inputs and defers faults", () => {
  const { runtime, scheduler, asset } = resetPump();
  expect(runtime.setMemberValue(asset.id, "target", 3)).toBe(true);
  runtime.resetMembers(asset.id, ["pressure"]);
  scheduler.tick();
  expect(asset.activeFaults.has("sensor")).toBe(false);
  expect(asset.members.get("speed")).toMatchObject({ value: 3, quality: "good" });
  expect(asset.members.get("pressure")).toMatchObject({ value: 1, quality: "good" });
  scheduler.tick();
  expect(asset.activeFaults.has("sensor")).toBe(true);
});

test("resets without a usable initial value discard only the affected process readings", () => {
  const { runtime, scheduler, asset } = resetPump();
  scheduler.tick();
  expect(asset.previousProcessValues.get("speed")).toBe(1);
  expect(asset.previousProcessValues.get("pressure")).toBe(1);
  expect(runtime.setParameter(asset.id, "rated_rpm", 0).success).toBe(true);
  runtime.resetMembers(asset.id, ["speed", "pressure"]);
  expect(asset.members.get("speed")?.quality).toBe("uncertain");
  expect(asset.members.get("pressure")?.quality).toBe("bad");
  expect([...asset.previousProcessValues]).toEqual([["target", 1]]);

  expect(runtime.setParameter(asset.id, "rated_rpm", 750).success).toBe(true);
  runtime.resetMembers(asset.id, ["pressure"]);
  expect(asset.members.get("pressure")).toMatchObject({ value: 2, quality: "good" });
  expect(asset.previousProcessValues.get("pressure")).toBe(2);
});

test("a reset applies current fault quality without waiting for another tick", () => {
  const { runtime, asset } = resetPump();
  runtime.triggerFault(asset.id, "sensor");
  runtime.resetMembers(asset.id, ["pressure"]);
  expect(asset.members.get("pressure")?.quality).toBe("uncertain");
  runtime.clearFault(asset.id, "sensor");
  runtime.resetMembers(asset.id, ["pressure"]);
  expect(asset.members.get("pressure")?.quality).toBe("good");
});

test.each([
  { effect: { type: "gap", probability: 1, duration: 2 }, quality: "bad" },
  {
    effect: { type: "stuck", probability: 1, duration_s: 60, quality: "uncertain" },
    quality: "uncertain",
  },
  { effect: { type: "gap", probability: 0, duration: 2 }, quality: "good" },
] as const)(
  "a reset preserves observations of $quality quality until evaluation",
  ({ effect, quality }) => {
    const { runtime, scheduler, asset } = resetPump(effect);
    scheduler.tick();
    const frozen = { value: 1, timestamp: 1, quality };
    expect(asset.members.get("pressure")).toEqual(frozen);
    expect(runtime.setParameter(asset.id, "rated_rpm", 750).success).toBe(true);
    runtime.resetMembers(asset.id, ["pressure"], 10);
    expect(asset.previousProcessValues.get("pressure")).toBe(2);
    expect(asset.members.get("pressure")).toEqual(frozen);
    runtime.triggerFault(asset.id, "sensor");
    runtime.resetMembers(asset.id, ["pressure"], 11);
    expect(asset.members.get("pressure")).toEqual({
      ...frozen,
      quality: quality === "bad" ? "bad" : "uncertain",
    });
  },
);

test("a threshold follows current process values during an observation gap", () => {
  const { runtime, asset, sample, powered } = feeder(true);
  expect(sample()).toMatchObject({ value: 1, quality: "bad" });
  expect(powered()).toMatchObject({ value: true, quality: "good" });
  runtime.setMemberValue(asset.id, "permit", 4);
  expect(sample()).toMatchObject({ value: 1, quality: "bad" });
  expect(powered()).toMatchObject({ value: false, quality: "good" });
  sample();
  expect(asset.members.get("prior_power")).toMatchObject({ value: 0.25, quality: "good" });
});

test("failed feeder readings stay unavailable through quarantine until a successful sample", () => {
  const { runtime, scheduler, asset, sample, powered } = feeder();
  expect(sample()).toMatchObject({ value: 1, quality: "good" });
  expect(powered()).toMatchObject({ value: true, quality: "good" });
  runtime.setMemberValue(asset.id, "permit", 0);
  expect(sample()).toMatchObject({ value: 1, quality: "bad" });
  expect(powered()?.quality).toBe("bad");
  for (let i = 0; i < 4; i++) scheduler.tick();
  expect(scheduler.isQuarantined(asset.id)).toBe(true);
  runtime.setMemberValue(asset.id, "permit", 1);
  expect(sample()?.quality).toBe("bad");
  expect(powered()?.quality).toBe("bad");
  scheduler.unquarantineAsset(asset.id);
  expect(sample()).toMatchObject({ value: 1, quality: "good" });
  expect(powered()).toMatchObject({ value: true, quality: "good" });
});
