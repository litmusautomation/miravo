import { expect, test } from "bun:test";
import { createCoreStack, createPumpModel } from "./test-fixtures.ts";

test("spawn variation stays inside model parameter bounds", () => {
  const { runtime } = createCoreStack();
  runtime.registerModel(
    createPumpModel({
      parameters: {
        rated_flow: { type: "float", default: 100, min: 99, max: 101 },
        poles: { type: "int", default: 4, min: 3, max: 5 },
      },
    }),
  );
  const assets = runtime.spawn("pump", 50, { variation: 1 });
  expect(assets).toHaveLength(50);
  for (const asset of assets) {
    expect(asset.parameters["rated_flow"]).toBeGreaterThanOrEqual(99);
    expect(asset.parameters["rated_flow"]).toBeLessThanOrEqual(101);
    expect(asset.parameters["poles"]).toBeGreaterThanOrEqual(3);
    expect(asset.parameters["poles"]).toBeLessThanOrEqual(5);
    expect(Number.isSafeInteger(asset.parameters["poles"])).toBe(true);
  }
});
