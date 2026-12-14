import { expect, test } from "bun:test";
import { AssetModelSchema, MiravoTemplateSchema } from "@miravo/shared";
import { createEngine } from "../engine.ts";
import { batchStage, flow, sourceStage } from "./plant-flow-fixture.ts";

function feederPlant(member: string) {
  const { runtime, scheduler } = createEngine({
    factoryName: "test",
    tickIntervalMs: 1000,
    persistence: { enabled: false },
  });
  const setting = { kind: "variable", data_type: "Double", access: "readwrite", default: 1 };
  const output = (expression: string) => ({
    kind: "variable",
    data_type: "Double",
    access: "read",
    generator: { type: "expression", expression },
  });
  runtime.registerModel(
    AssetModelSchema.parse({
      schema_version: "2",
      model: { name: "machine" },
      inputs: { supply: { default: 0 } },
      members: {
        permit: setting,
        divisor: setting,
        diagnostic: output("1 / divisor"),
        power: output("$port.supply * permit"),
      },
    }),
  );
  const ids = ["utility", "grid", "src1", "pack"];
  runtime.lines.configure(
    MiravoTemplateSchema.parse({
      kind: "MiravoTemplate",
      version: "1",
      name: "test",
      areas: [
        {
          name: "area",
          lines: [{ name: "line", assets: ids.map((id) => ({ id, model: "machine" })) }],
        },
      ],
      flows: [
        flow([sourceStage(1), batchStage("pack", ["pack"], ["src"], { cycle_s: 1 })], {
          power_available: { asset: "grid", member },
        }),
      ],
    }),
  );
  runtime.spawn("machine", 1, { assetName: "utility" });
  runtime.spawn("machine", 1, {
    assetName: "grid",
    inputBindings: { supply: { asset: "utility", member: "permit" } },
  });
  runtime.spawn("machine", 1, {
    assetName: "src1",
    inputBindings: { supply: { asset: "grid", member } },
  });
  runtime.spawn("machine", 1, { assetName: "pack" });
  const source = (member: string) => runtime.getAsset("src1")?.members.get(member)?.value;
  return { runtime, scheduler, source };
}

test("a sibling failure quarantines feeder power until reevaluation, even across a permit change", () => {
  const { runtime, scheduler, source } = feederPlant("power");
  runtime.setMemberValue("grid", "divisor", 0);
  for (let i = 0; i < 4; i++) scheduler.tick();
  expect(source("power")).toBe(1);
  expect(source("good_count")).toBeGreaterThan(0);
  scheduler.tick();
  expect(scheduler.isQuarantined("grid")).toBe(true);
  runtime.setMemberValue("utility", "permit", 0);
  scheduler.tick();
  const stopped = source("good_count");
  expect([source("power"), source("stop_reason")]).toEqual([0, "power_loss"]);
  runtime.setMemberValue("grid", "divisor", 2);
  scheduler.unquarantineAsset("grid");
  scheduler.tick();
  expect(source("power")).toBe(0);
  expect(source("good_count")).toBe(stopped);
  expect(runtime.getAsset("grid")?.members.get("diagnostic")?.value).toBe(0.5);
  runtime.setMemberValue("utility", "permit", 1);
  for (let i = 0; i < 3; i++) scheduler.tick();
  expect(source("power")).toBe(1);
  expect(Number(source("good_count"))).toBeGreaterThan(Number(stopped));
});

test("a static feeder setting survives quarantine but cannot supply power during failed recovery", () => {
  const { runtime, scheduler, source } = feederPlant("permit");
  scheduler.setTimeMultiplier(2);
  runtime.setMemberValue("grid", "permit", 2);
  runtime.setMemberValue("grid", "divisor", 0);
  for (let i = 0; i < 5; i++) scheduler.tick();
  expect(scheduler.isQuarantined("grid")).toBe(true);
  scheduler.unquarantineAsset("grid");
  scheduler.tick();
  expect(source("power")).toBe(0);
  expect(source("stop_reason")).toBe("power_loss");
  const stopped = source("good_count");
  runtime.setMemberValue("grid", "divisor", 1);
  scheduler.tick();
  expect(source("power")).toBe(2);
  expect(Number(source("good_count"))).toBeGreaterThan(Number(stopped));
});
