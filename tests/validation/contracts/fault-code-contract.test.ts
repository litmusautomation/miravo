import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");

const MODELS = [
  "air-compressor",
  "cartoner",
  "case-packer",
  "compressed-air-system",
  "curing-room",
  "dispensing-booth",
  "dock-counter",
  "hot-water-boiler",
  "industrial-chiller",
  "pouching-machine",
  "process-kettle",
  "purified-water-system",
  "rotary-die-cutter",
  "slot-die-coater",
  "utility-meter",
  "vacuum-planetary-mixer",
  "weather-station",
] as const;

describe("Validation Contracts: fault codes", () => {
  for (const name of MODELS) {
    test(`${name}: the active fault code enum lists its fallback and every fault`, async () => {
      const model = await loadAssetModel(resolve(MODELS_DIR, `${name}.asset.yaml`));
      for (const [memberName, member] of Object.entries(model.members)) {
        if (member.binding?.type !== "active-fault-code") continue;
        const published = new Set(member.enum_values ?? []);
        expect(published.has(member.binding.fallback)).toBe(true);
        for (const fault of model.faults ?? []) {
          expect([memberName, fault.name, published.has(fault.name)]).toEqual([
            memberName,
            fault.name,
            true,
          ]);
        }
      }
    });
  }
});
