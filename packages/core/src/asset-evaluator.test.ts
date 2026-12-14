import { expect, test } from "bun:test";
import { createBareSchedulerStack, createPumpModel } from "./test-fixtures.ts";

function feeder(gap = false) {
  const { runtime, scheduler } = createBareSchedulerStack();
  runtime.registerModel(
    createPumpModel({
      members: {
        permit: { kind: "variable", data_type: "Double", access: "readwrite", default: 1 },
        power: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "expression", expression: "1 / permit", min: null, max: null },
          observation_effects: gap ? [{ type: "gap", probability: 1, duration: 2 }] : [],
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
  return { runtime, scheduler, asset, sample, powered };
}

test("a threshold follows current process values during an observation gap", () => {
  const { runtime, asset, sample, powered } = feeder(true);
  expect(sample()).toMatchObject({ value: 1, quality: "bad" });
  expect(powered()).toMatchObject({ value: true, quality: "good" });
  runtime.setMemberValue(asset.id, "permit", 4);
  expect(sample()).toMatchObject({ value: 1, quality: "bad" });
  expect(powered()).toMatchObject({ value: false, quality: "good" });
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
