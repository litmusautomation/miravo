import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { AssetModel, MiravoTemplate } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { createEngine } from "./engine.ts";
import { validateTemplateInputs } from "./template-inputs.ts";
import { createTmpFileUtils } from "./test-tmp-utils.ts";

const { tmpDir, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-asset-display"),
);

afterEach(async () => {
  await cleanupTmpDir();
});

const PUMP: AssetModel = {
  schema_version: "2",
  model: { name: "pump" },
  display: { headline: ["flow_rate"] },
  members: {
    flow_rate: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      eu_range: [0, 80],
      default: 40,
    },
  },
};

const TANK: AssetModel = {
  schema_version: "2",
  model: { name: "tank" },
  inputs: {
    supply_a: { default: 0, flow: "in", medium: "water" },
    supply_b: { default: 0, flow: "in", medium: "water" },
    return_a: { default: 0, flow: "out" },
    demand: { default: 0 },
  },
  members: {
    level: { kind: "variable", data_type: "Double", access: "read", default: 1 },
  },
};

const PLAIN: AssetModel = {
  schema_version: "2",
  model: { name: "plain" },
  members: { level: { kind: "variable", data_type: "Double", access: "read", default: 1 } },
};

function spawnFactory(engine: ReturnType<typeof createEngine>): void {
  for (const model of [PUMP, TANK, PLAIN]) engine.runtime.registerModel(model);
  engine.runtime.spawn("pump", 1, { assetName: "pump-001" });
  engine.runtime.spawn("tank", 1, {
    assetName: "tank-001",
    displayName: "Buffer tank",
    inputBindings: {
      supply_a: { asset: "pump-001", member: "flow_rate", medium: "heat" },
      supply_b: { asset: "pump-001", member: "flow_rate" },
      return_a: { asset: "pump-001", member: "flow_rate", medium: "coolant" },
      demand: { asset: "pump-001", member: "flow_rate" },
    },
  });
  engine.runtime.spawn("plain", 1, { assetName: "plain-001" });
}

function fixOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return err instanceof MiravoError ? err.fix : "";
  }
  return "";
}

describe("resolved display, flow and medium", () => {
  test("the model headline is reported, ports resolve their medium", () => {
    const engine = createEngine({
      factoryName: "display-resolve",
      persistence: { enabled: false },
    });
    spawnFactory(engine);
    const details = new Map(engine.getAssetDetails().map((d) => [d.id, d]));

    expect(details.get("tank-001")?.display).toEqual({ headline: [] });
    expect(details.get("pump-001")?.display).toEqual({ headline: ["flow_rate"] });
    expect(details.get("plain-001")?.display).toEqual({ headline: [] });

    const flowMember = details.get("pump-001")?.members.find((m) => m.name === "flow_rate");
    expect(flowMember?.range).toEqual([0, 80]);
    expect(details.get("plain-001")?.members[0]?.range).toBeUndefined();

    const inputs = new Map(details.get("tank-001")?.inputs.map((i) => [i.port, i]));
    expect(inputs.get("supply_a")).toMatchObject({ flow: "in", medium: "heat" });
    expect(inputs.get("supply_b")).toMatchObject({ flow: "in", medium: "water" });
    expect(inputs.get("return_a")).toMatchObject({ flow: "out", medium: "coolant" });
    expect(inputs.get("demand")?.flow).toBeUndefined();
    expect(inputs.get("demand")?.medium).toBeUndefined();
  });

  test("a binding with pipe: false reports no flow and no medium, like a signal", () => {
    const engine = createEngine({ factoryName: "display-pipe", persistence: { enabled: false } });
    for (const model of [PUMP, TANK]) engine.runtime.registerModel(model);
    engine.runtime.spawn("pump", 1, { assetName: "pump-001" });
    engine.runtime.spawn("tank", 1, {
      assetName: "tank-001",
      inputBindings: {
        supply_a: { asset: "pump-001", member: "flow_rate", pipe: false },
        supply_b: { asset: "pump-001", member: "flow_rate" },
      },
    });
    const inputs = new Map(
      engine
        .getAssetDetails()
        .find((d) => d.id === "tank-001")
        ?.inputs.map((i) => [i.port, i]),
    );
    expect(inputs.get("supply_a")).toEqual({
      port: "supply_a",
      asset: "pump-001",
      member: "flow_rate",
    });
    expect(inputs.get("supply_b")).toMatchObject({ flow: "in", medium: "water" });
  });

  test("display, flow and medium survive a persisted-state restore", async () => {
    const options = {
      factoryName: "display-restore",
      persistence: { enabled: true, stateDir: tmpDir },
    };
    const first = createEngine(options);
    spawnFactory(first);
    await first.start();
    const before = first.getAssetDetails();
    await first.stop();

    const second = createEngine(options);
    for (const model of [PUMP, TANK, PLAIN]) second.runtime.registerModel(model);
    await second.start();
    const after = second.getAssetDetails();
    await second.stop();

    expect(after).toHaveLength(3);
    for (const detail of before) {
      const restored = after.find((d) => d.id === detail.id);
      expect(restored?.display).toEqual(detail.display);
      expect(restored?.name).toBe(detail.name);
      expect(restored?.inputs).toEqual(detail.inputs);
    }
    expect(after.find((d) => d.id === "tank-001")?.name).toBe("Buffer tank");
    expect(
      after.find((d) => d.id === "tank-001")?.inputs.find((i) => i.port === "supply_a")?.medium,
    ).toBe("heat");
  });

  test("a restore resolves against the current model file, not values saved earlier", async () => {
    const options = {
      factoryName: "display-restore-edited",
      persistence: { enabled: true, stateDir: tmpDir },
    };
    const first = createEngine(options);
    spawnFactory(first);
    await first.start();
    await first.stop();

    const editedPump: AssetModel = { ...PUMP, display: { headline: [] } };
    const editedTank: AssetModel = {
      ...TANK,
      display: { headline: [] },
      inputs: {
        ...TANK.inputs,
        supply_b: { default: 0, flow: "out", medium: "steam" },
      },
    };
    const second = createEngine(options);
    for (const model of [editedPump, editedTank, PLAIN]) second.runtime.registerModel(model);
    await second.start();
    const after = new Map(second.getAssetDetails().map((d) => [d.id, d]));
    await second.stop();

    expect(after.get("pump-001")?.display).toEqual({ headline: [] });
    expect(after.get("tank-001")?.name).toBe("Buffer tank");
    const inputs = new Map(after.get("tank-001")?.inputs.map((i) => [i.port, i]));
    expect(inputs.get("supply_b")).toMatchObject({ flow: "out", medium: "steam" });
    expect(inputs.get("supply_a")).toMatchObject({ flow: "in", medium: "heat" });
  });

  test("the saved state holds only what the template entry gave", async () => {
    const options = {
      factoryName: "display-saved-shape",
      persistence: { enabled: true, stateDir: tmpDir },
    };
    const engine = createEngine(options);
    spawnFactory(engine);
    await engine.start();
    await engine.stop();
    const saved = JSON.parse(await Bun.file(`${tmpDir}/display-saved-shape.json`).text()) as {
      assets: {
        id: string;
        display?: unknown;
        displayName?: string;
        inputBindings?: unknown;
      }[];
    };
    const tank = saved.assets.find((a) => a.id === "tank-001");
    expect(tank?.displayName).toBe("Buffer tank");
    expect(saved.assets.find((a) => a.id === "pump-001")?.displayName).toBeUndefined();
    expect(tank?.inputBindings).toEqual({
      supply_a: { asset: "pump-001", member: "flow_rate", medium: "heat" },
      supply_b: { asset: "pump-001", member: "flow_rate" },
      return_a: { asset: "pump-001", member: "flow_rate", medium: "coolant" },
      demand: { asset: "pump-001", member: "flow_rate" },
    });
    expect(saved.assets.every((a) => a.display === undefined)).toBe(true);
  });

  test("a spawn that binds a physical port with no medium is rejected with the fix", () => {
    const engine = createEngine({
      factoryName: "display-nomedium",
      persistence: { enabled: false },
    });
    for (const model of [PUMP, TANK]) engine.runtime.registerModel(model);
    engine.runtime.spawn("pump", 1, { assetName: "pump-001" });
    const error = fixOf(() =>
      engine.runtime.spawn("tank", 1, {
        assetName: "tank-001",
        inputBindings: { return_a: { asset: "pump-001", member: "flow_rate" } },
      }),
    );
    expect(error).toContain(
      'Set inputs.return_a.medium in the template binding, or set medium on input "return_a"',
    );
    expect(engine.runtime.getAsset("tank-001")).toBeUndefined();
  });

  test("a spawn that sets pipe: false together with a medium is rejected with the fix", () => {
    const engine = createEngine({
      factoryName: "display-pipemedium",
      persistence: { enabled: false },
    });
    for (const model of [PUMP, TANK]) engine.runtime.registerModel(model);
    engine.runtime.spawn("pump", 1, { assetName: "pump-001" });
    const error = fixOf(() =>
      engine.runtime.spawn("tank", 1, {
        assetName: "tank-001",
        inputBindings: {
          supply_a: { asset: "pump-001", member: "flow_rate", medium: "heat", pipe: false },
        },
      }),
    );
    expect(error).toContain("remove `pipe: false` or remove `medium`");
  });
});

function templateOf(
  inputs: Record<string, { asset: string; member: string; medium?: "heat"; pipe?: false }>,
): MiravoTemplate {
  return {
    kind: "MiravoTemplate" as const,
    version: "1",
    name: "t",
    areas: [
      {
        name: "a",
        lines: [
          {
            name: "l",
            assets: [
              { model: "pump", id: "pump-001", count: 1, variation: 0 },
              { model: "tank", id: "tank-001", count: 1, variation: 0, inputs },
            ],
          },
        ],
      },
    ],
  };
}

describe("template binding medium checks", () => {
  const models = new Map<string, AssetModel>([
    ["pump", PUMP],
    ["tank", TANK],
  ]);

  test("a medium on a signal port names the model input to mark", () => {
    const issues = validateTemplateInputs(
      templateOf({ demand: { asset: "pump-001", member: "flow_rate", medium: "heat" } }),
      models,
      "t.miravo.yaml",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.fix).toContain('Add flow: in or flow: out to input "demand" in model "tank"');
    expect(issues[0]?.fix).toContain("remove medium from the binding");
  });

  test("pipe: false on a signal port says the port is already a signal", () => {
    const issues = validateTemplateInputs(
      templateOf({ demand: { asset: "pump-001", member: "flow_rate", pipe: false } }),
      models,
      "t.miravo.yaml",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.fix).toContain("The port is already a signal; remove `pipe: false`");
  });

  test("pipe: false together with medium says to remove one", () => {
    const issues = validateTemplateInputs(
      templateOf({
        supply_a: { asset: "pump-001", member: "flow_rate", medium: "heat", pipe: false },
      }),
      models,
      "t.miravo.yaml",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.fix).toContain("remove `pipe: false` or remove `medium`");
  });

  test("a physical port with no medium anywhere names both places to set it", () => {
    const issues = validateTemplateInputs(
      templateOf({ return_a: { asset: "pump-001", member: "flow_rate" } }),
      models,
      "t.miravo.yaml",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.fix).toContain("inputs.return_a.medium in the template binding");
    expect(issues[0]?.fix).toContain('medium on input "return_a" in model "tank"');
  });

  test("a physical port with a model medium or a binding medium is accepted", () => {
    const issues = validateTemplateInputs(
      templateOf({
        supply_a: { asset: "pump-001", member: "flow_rate" },
        return_a: { asset: "pump-001", member: "flow_rate", medium: "heat" },
      }),
      models,
      "t.miravo.yaml",
    );
    expect(issues).toEqual([]);
  });
});
