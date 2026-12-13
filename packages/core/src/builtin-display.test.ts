import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { AssetModel } from "@miravo/shared";
import { bindingList } from "@miravo/shared";
import { loadAssetModel, loadTemplate } from "./config-loader.ts";

const contentDir = resolve(import.meta.dir, "..", "..", "content");
const modelsDir = resolve(contentDir, "models");

interface Coupling {
  readonly from: string;
  readonly to: string;
  readonly medium: string;
}

const key = (c: Coupling): string => `${c.from} -> ${c.to} (${c.medium})`;

async function couplingsOf(name: string): Promise<readonly string[]> {
  const template = await loadTemplate(
    resolve(contentDir, "templates", name, `${name}.miravo.yaml`),
  );
  const models = new Map<string, AssetModel>();
  const found = new Map<string, Coupling>();
  const add = (c: Coupling): void => void found.set(key(c), c);
  for (const area of template.areas) {
    for (const line of area.lines) {
      for (const assignment of line.assets) {
        let model = models.get(assignment.model);
        if (!model) {
          model = await loadAssetModel(resolve(modelsDir, `${assignment.model}.asset.yaml`));
          models.set(assignment.model, model);
        }
        for (const [port, written] of Object.entries(assignment.inputs ?? {})) {
          for (const binding of bindingList(written)) {
            const def = model.inputs?.[port];
            if (def?.flow === undefined || binding.pipe === false) continue;
            if (assignment.id === undefined) {
              throw new Error(
                `${name}: ${assignment.model} binds physical port ${port} but has no id`,
              );
            }
            const medium = binding.medium ?? def.medium;
            if (medium === undefined)
              throw new Error(`${name}: ${assignment.id}.${port} has no medium`);
            add(
              def.flow === "in"
                ? { from: binding.asset, to: assignment.id, medium }
                : { from: assignment.id, to: binding.asset, medium },
            );
          }
        }
      }
    }
  }
  for (const pipe of template.pipes ?? []) add(pipe);
  return [...found.keys()].sort();
}

const EXPECTED: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "water-treatment",
    [
      "pump-001 -> tank-001 (water)",
      "pump-002 -> tank-001 (water)",
      "tank-001 -> tank-002 (water)",
      "tank-002 -> pump-004 (water)",
      "tank-002 -> tank-003 (water)",
      "tank-003 -> pump-005 (water)",
      "tank-003 -> pump-006 (water)",
      "compressor-001 -> tank-001 (air)",
      "pump-003 -> tank-002 (water)",
    ],
  ],
  [
    "district-heating",
    [
      "boiler-001 -> accumulator-001 (heat)",
      "boiler-002 -> accumulator-001 (heat)",
      "boiler-003 -> accumulator-001 (heat)",
      "accumulator-001 -> network-pump-001 (heat)",
      "accumulator-001 -> network-pump-002 (heat)",
      "network-pump-001 -> sub-hospital-001 (heat)",
      "network-pump-001 -> sub-university-001 (heat)",
      "network-pump-001 -> sub-residential-001 (heat)",
      "network-pump-001 -> sub-office-001 (heat)",
      "network-pump-002 -> sub-hospital-001 (heat)",
      "network-pump-002 -> sub-university-001 (heat)",
      "network-pump-002 -> sub-residential-001 (heat)",
      "network-pump-002 -> sub-office-001 (heat)",
      "sub-hospital-001 -> primary-pump-001 (heat)",
      "sub-hospital-001 -> primary-pump-002 (heat)",
      "sub-university-001 -> primary-pump-001 (heat)",
      "sub-university-001 -> primary-pump-002 (heat)",
      "sub-residential-001 -> primary-pump-001 (heat)",
      "sub-residential-001 -> primary-pump-002 (heat)",
      "sub-office-001 -> primary-pump-001 (heat)",
      "sub-office-001 -> primary-pump-002 (heat)",
      "primary-pump-001 -> boiler-001 (heat)",
      "primary-pump-001 -> boiler-002 (heat)",
      "primary-pump-001 -> boiler-003 (heat)",
      "primary-pump-002 -> boiler-001 (heat)",
      "primary-pump-002 -> boiler-002 (heat)",
      "primary-pump-002 -> boiler-003 (heat)",
    ],
  ],
  [
    "pharma-cleanroom",
    [
      "makeup-air-001 -> zone-b-001 (air)",
      "makeup-air-001 -> zone-c-001 (air)",
      "makeup-air-002 -> zone-d-001 (air)",
      "makeup-air-002 -> gowning-001 (air)",
      "chw-buffer-001 -> chw-pump-001 (coolant)",
      "chw-buffer-001 -> chw-pump-002 (coolant)",
      "chw-pump-001 -> chiller-001 (coolant)",
      "chw-pump-001 -> chiller-002 (coolant)",
      "chw-pump-002 -> chiller-001 (coolant)",
      "chw-pump-002 -> chiller-002 (coolant)",
      "chiller-001 -> zone-b-001 (coolant)",
      "chiller-001 -> zone-c-001 (coolant)",
      "chiller-001 -> zone-d-001 (coolant)",
      "chiller-001 -> gowning-001 (coolant)",
      "chiller-002 -> zone-b-001 (coolant)",
      "chiller-002 -> zone-c-001 (coolant)",
      "chiller-002 -> zone-d-001 (coolant)",
      "chiller-002 -> gowning-001 (coolant)",
      "zone-b-001 -> chw-buffer-001 (coolant)",
      "zone-c-001 -> chw-buffer-001 (coolant)",
      "zone-d-001 -> chw-buffer-001 (coolant)",
      "gowning-001 -> chw-buffer-001 (coolant)",
      "clean-steam-001 -> zone-b-001 (steam)",
      "clean-steam-001 -> zone-c-001 (steam)",
      "clean-steam-001 -> zone-d-001 (steam)",
      "clean-steam-001 -> gowning-001 (steam)",
    ],
  ],
  [
    "smart-factory",
    [
      "chiller-001 -> cnc-001 (coolant)",
      "cnc-001 -> pump-001 (coolant)",
      "pump-001 -> chiller-001 (coolant)",
      "air-001 -> press-001 (air)",
      "air-001 -> robot-001 (air)",
      "air-001 -> robot-002 (air)",
    ],
  ],
  [
    "backup-power",
    [
      "tank-001 -> tank-002 (fuel)",
      "tank-002 -> generator-001 (fuel)",
      "tank-002 -> generator-002 (fuel)",
      "tank-002 -> generator-003 (fuel)",
      "compressor-001 -> air-receiver-001 (air)",
      "air-receiver-001 -> generator-001 (air)",
      "air-receiver-001 -> generator-002 (air)",
      "air-receiver-001 -> generator-003 (air)",
      "switchgear-001 -> motor-001 (power)",
      "pump-001 -> chiller-001 (coolant)",
      "pump-001 -> chiller-002 (coolant)",
      "pump-002 -> chiller-001 (coolant)",
      "pump-002 -> chiller-002 (coolant)",
    ],
  ],
  [
    "commercial-building",
    [
      "pump-001 -> chiller-001 (coolant)",
      "pump-002 -> boiler-001 (heat)",
      "chiller-001 -> rtu-001 (coolant)",
      "chiller-001 -> rtu-002 (coolant)",
      "chiller-001 -> rtu-003 (coolant)",
      "boiler-001 -> rtu-001 (heat)",
      "boiler-001 -> rtu-002 (heat)",
      "boiler-001 -> rtu-003 (heat)",
    ],
  ],
  [
    "proveit-kestrel-pharma",
    [
      "air-compressor-01 -> air-system-01 (air)",
      "air-compressor-02 -> air-system-01 (air)",
      "air-handler-01 -> env-monitor-01 (air)",
      "air-system-01 -> cartoner-01 (air)",
      "air-system-01 -> case-packer-01 (air)",
      "air-system-01 -> pouching-machine-01 (air)",
      "air-system-01 -> slot-die-coater-01 (air)",
      "boiler-01 -> air-handler-01 (heat)",
      "boiler-01 -> kettle-01 (heat)",
      "gas-meter-01 -> boiler-01 (fuel)",
      "process-chiller-01 -> curing-room-a-01 (coolant)",
      "process-chiller-01 -> curing-room-b-01 (coolant)",
      "process-chiller-01 -> planetary-mixer-01 (coolant)",
      "process-chiller-01 -> planetary-mixer-02 (coolant)",
      "purified-water-01 -> kettle-01 (water)",
    ],
  ],
]);

describe("built-in templates declare the pipework their floors draw", () => {
  for (const [name, expected] of EXPECTED) {
    test(`${name} couplings`, async () => {
      expect(await couplingsOf(name)).toEqual([...expected].sort());
    });
  }
});

describe("built-in models declare their headline members", () => {
  const names = [...new Bun.Glob("*.asset.yaml").scanSync(modelsDir)].sort();

  test("all shared models have display coverage", () => {
    expect(names).toHaveLength(38);
  });

  for (const file of names) {
    test(`${file} has 1 to 3 numeric headline members`, async () => {
      const model = await loadAssetModel(resolve(modelsDir, file));
      const headline = model.display?.headline ?? [];
      expect(headline.length).toBeGreaterThanOrEqual(1);
      expect(headline.length).toBeLessThanOrEqual(3);
      expect(new Set(headline).size).toBe(headline.length);
      for (const name of headline) expect(model.members[name]?.kind).toBe("variable");
    });
  }
});
