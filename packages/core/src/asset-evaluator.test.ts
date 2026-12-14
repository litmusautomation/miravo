import { expect, test } from "bun:test";
import { createBareSchedulerStack, createPumpModel } from "./test-fixtures.ts";

test("failed feeder readings stay unavailable through quarantine until a successful sample", () => {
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
  expect(sample()).toMatchObject({ value: 1, quality: "good" });
  runtime.setMemberValue(asset.id, "permit", 0);
  expect(sample()).toMatchObject({ value: 1, quality: "bad" });
  for (let i = 0; i < 4; i++) scheduler.tick();
  expect(scheduler.isQuarantined(asset.id)).toBe(true);
  runtime.setMemberValue(asset.id, "permit", 1);
  expect(sample()?.quality).toBe("bad");
  scheduler.unquarantineAsset(asset.id);
  expect(sample()).toMatchObject({ value: 1, quality: "good" });
});
