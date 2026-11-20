import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadAssetModel } from "./config-loader.ts";
import { invokeMethod } from "./method-invoker.ts";
import { createCoreStack } from "./test-fixtures.ts";

const modelsDir = resolve(import.meta.dir, "..", "..", "content", "models");

const PRECURSOR_FAULTS = [
  ["centrifugal-pump", "bearing_wear"],
  ["ac-induction-motor", "bearing_defect_inner_race"],
  ["air-compressor", "valve_leak"],
  ["belt-conveyor", "belt_misalignment"],
  ["industrial-robot", "joint_overtemp"],
] as const;

describe("built-in predictive-maintenance content", () => {
  for (const [modelName, faultName] of PRECURSOR_FAULTS) {
    test(`${modelName}: ${faultName} has a precursor on members the fault also affects`, async () => {
      const model = await loadAssetModel(resolve(modelsDir, `${modelName}.asset.yaml`));
      const fault = model.faults?.find((candidate) => candidate.name === faultName);
      const precursor = fault?.precursor;
      if (!fault || !precursor) throw new Error(`${faultName} must declare a precursor.`);

      expect(precursor.duration_s).toBeGreaterThanOrEqual(600);
      for (const member of Object.keys(precursor.effects)) {
        expect(Object.keys(fault.effects)).toContain(member);
      }
    });

    test(`${modelName}: Maintain restores a worn asset to the healthy stage`, async () => {
      const model = await loadAssetModel(resolve(modelsDir, `${modelName}.asset.yaml`));
      const stack = createCoreStack(11);
      stack.runtime.registerModel(model);
      const [asset] = stack.runtime.spawn(modelName, 1, { startingHours: 1_000_000 });
      if (!asset) throw new Error("spawn returned no assets");
      const stages = model.lifecycle?.stages ?? [];
      expect(asset.lifecycleStage).toBe(stages[stages.length - 1]?.name as string);

      const result = invokeMethod(asset.id, "Maintain", {}, stack.runtime);

      expect(result.success).toBe(true);
      expect(asset.lifecycleStage).toBe(stages[0]?.name as string);
    });
  }
});
