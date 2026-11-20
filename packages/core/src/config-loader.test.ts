import { afterEach, describe, expect, test } from "bun:test";
import {
  AssetModelSchema,
  ConfigNotFoundError,
  ConfigValidationError,
  MAX_ASSET_COUNT,
  MAX_MEMBERS_PER_MODEL,
  MiravoTemplateSchema,
  SineGeneratorSchema,
} from "@miravo/shared";
import { loadAssetModel, loadTemplate } from "./config-loader.ts";
import { createTmpFileUtils } from "./test-tmp-utils.ts";

const { writeTmpFile, cleanupTmpDir } = createTmpFileUtils(`${import.meta.dir}/.tmp-test-configs`);

afterEach(cleanupTmpDir);

async function expectConfigValidationError(
  fn: () => Promise<unknown>,
  expectedPath: string,
): Promise<void> {
  try {
    await fn();
    expect.unreachable("Should have thrown");
  } catch (err) {
    if (!(err instanceof ConfigValidationError)) throw err;
    expect(err.filePath).toBe(expectedPath);
    expect(err.fix).toBeTruthy();
  }
}

describe("Config Loader", () => {
  test("loads and validates a valid .asset.yaml", async () => {
    const yaml = `
schema_version: "2"
model:
  name: test-motor
members:
  rpm:
    kind: variable
    data_type: Double
    access: read
    unit: rpm
    generator:
      type: noise
      center: 1500
      stddev: 10
`;
    const path = await writeTmpFile("test-motor.asset.yaml", yaml);
    const model = await loadAssetModel(path);

    expect(model.model.name).toBe("test-motor");
    expect(Object.keys(model.members).length).toBe(1);
    expect(model.members["rpm"]).toBeDefined();
  });

  test("loads and validates a valid .miravo.yaml template", async () => {
    const yaml = `
kind: MiravoTemplate
version: "1"
name: Test Factory
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: test-motor
            count: 2
`;
    const path = await writeTmpFile("test-factory.miravo.yaml", yaml);
    const template = await loadTemplate(path);

    expect(template.name).toBe("Test Factory");
    expect(template.areas.length).toBe(1);
    expect(template.areas[0]?.name).toBe("production");
  });

  test("invalid schema throws ConfigValidationError with filePath and fix message", async () => {
    const yaml = `
schema_version: "2"
model:
  name: bad-model
members: {}
`;
    const path = await writeTmpFile("bad-model.asset.yaml", yaml);
    await expectConfigValidationError(() => loadAssetModel(path), path);
  });

  test("rejects template asset assignment count above default limit", () => {
    const result = MiravoTemplateSchema.safeParse({
      kind: "MiravoTemplate",
      version: "1",
      name: "too-many-assets",
      areas: [
        {
          name: "area1",
          lines: [{ name: "line1", assets: [{ model: "pump", count: MAX_ASSET_COUNT + 1 }] }],
        },
      ],
    });
    expect(result.success).toBe(false);

    const ok = MiravoTemplateSchema.safeParse({
      kind: "MiravoTemplate",
      version: "1",
      name: "raised-asset-limit",
      areas: [
        {
          name: "area1",
          lines: [{ name: "line1", assets: [{ model: "pump", count: MAX_ASSET_COUNT + 1 }] }],
        },
      ],
      settings: { limits: { max_asset_count: MAX_ASSET_COUNT + 1 } },
    });
    expect(ok.success).toBe(true);
  });

  test("rejects invalid parameter reference string in generator config", () => {
    const valid = SineGeneratorSchema.safeParse({
      type: "sine",
      center: "$param.rated_rpm",
      amplitude: 50,
      period: 60,
    });
    expect(valid.success).toBe(true);

    const invalid = SineGeneratorSchema.safeParse({
      type: "sine",
      center: "just-a-string",
      amplitude: 50,
      period: 60,
    });
    expect(invalid.success).toBe(false);
  });

  test("rejects unsafe identifiers in asset model name and member name", () => {
    const result = AssetModelSchema.safeParse({
      schema_version: "2",
      model: { name: "pump/topic+1" },
      members: {
        "rpm#sensor": {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "rpm",
          generator: { type: "noise", center: 1500, stddev: 10 },
        },
      },
    });

    expect(result.success).toBe(false);
  });

  test("rejects models with too many members", () => {
    const members: Record<string, unknown> = {};
    for (let idx = 0; idx < MAX_MEMBERS_PER_MODEL + 1; idx++) {
      members[`member_${idx + 1}`] = {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "pu",
        generator: { type: "noise", center: idx, stddev: 1 },
      };
    }

    const result = AssetModelSchema.safeParse({
      schema_version: "2",
      model: { name: "pump" },
      members,
    });

    expect(result.success).toBe(false);
  });

  test("loads high-cardinality model when caller raises member limit", async () => {
    const members: string[] = [];
    for (let idx = 0; idx < MAX_MEMBERS_PER_MODEL + 1; idx++) {
      members.push(`
  member_${idx + 1}:
    kind: variable
    data_type: UInt16
    access: read
    default: 0`);
    }

    const path = await writeTmpFile(
      "large-model.asset.yaml",
      `
schema_version: "2"
model:
  name: large-model
members:${members.join("")}
`,
    );

    await expectConfigValidationError(() => loadAssetModel(path), path);
    const model = await loadAssetModel(path, { maxMembersPerModel: MAX_MEMBERS_PER_MODEL + 1 });
    expect(Object.keys(model.members)).toHaveLength(MAX_MEMBERS_PER_MODEL + 1);
  });

  test("rejects lifecycle duration_hours when max is less than min", () => {
    const result = AssetModelSchema.safeParse({
      schema_version: "2",
      model: { name: "pump" },
      members: {
        rpm: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "rpm",
          generator: { type: "noise", center: 1, stddev: 0.1 },
        },
      },
      lifecycle: {
        stages: [{ name: "new", duration_hours: [200, 100], effects: {} }],
      },
    });

    expect(result.success).toBe(false);
  });

  test("template with several schema errors reports each with path, line and hint", async () => {
    const yaml = `kind: MiravoTemplate
version: "1"
name: Multi
areas:
  - name: a
    lines:
      - name: l
        assets:
          - { model: pump, id: p1 }
          - { model: pump, id: p2, speed: 2 }
settings:
  time_multiplier: 5000
  seed: 3
`;
    const path = await writeTmpFile("multi.miravo.yaml", yaml);
    const error = await loadTemplate(path).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(error instanceof ConfigValidationError))
      throw new Error("expected ConfigValidationError");

    expect(error.diagnostics.map((d) => [d.message, d.line])).toEqual([
      ['areas[0].lines[0].assets[1]: unknown key "speed"', 10],
      ["settings.time_multiplier: 5000 is above the maximum 1000", 12],
    ]);
    expect(error.diagnostics[0]?.hint).toContain("Allowed keys: model, id, count");
    expect(error.diagnostics[1]?.hint).toBe("Allowed range: > 0 and <= 1000.");
    expect(error.message).not.toContain(path);
  });

  test("misspelled key gets a did-you-mean hint and missing key names an example", async () => {
    const yaml = `kind: MiravoTemplate
version: "1"
name: Typos
areas:
  - name: a
    lines:
      - name: l
        assets:
          - { modle: pump }
`;
    const path = await writeTmpFile("typos.miravo.yaml", yaml);
    const error = await loadTemplate(path).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(error instanceof ConfigValidationError))
      throw new Error("expected ConfigValidationError");

    const hints = error.diagnostics.map((d) => d.hint);
    expect(hints.some((h) => h.includes('Did you mean "model"?'))).toBe(true);
    expect(error.diagnostics.map((d) => d.message)).toContain(
      'areas[0].lines[0].assets[0]: missing required key "model"',
    );
  });

  test("malformed YAML surfaces parse error with actionable message", async () => {
    const yaml = `
schema_version: "2"
model:
  name: broken
members:
  rpm:
    kind: variable
    data_type: Double
    access: read
    unit: rpm
    generator:
      type: noise
      center: [1, 2
      stddev: 1
`;
    const path = await writeTmpFile("broken.asset.yaml", yaml);
    await expectConfigValidationError(() => loadAssetModel(path), path);
  });

  test("rejects unsafe template numeric settings boundaries", async () => {
    const yaml = `
kind: MiravoTemplate
version: "1"
name: bad-settings
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: test-motor
            count: 1
settings:
  tick_interval_ms: 0
  time_multiplier: 0
`;
    const path = await writeTmpFile("bad-settings.miravo.yaml", yaml);
    await expectConfigValidationError(() => loadTemplate(path), path);
  });

  test("rejects a template tick interval below the engine's 10 ms minimum", async () => {
    const yaml = `
kind: MiravoTemplate
version: "1"
name: fast-tick
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: test-motor
            count: 1
settings:
  tick_interval_ms: 5
`;
    const path = await writeTmpFile("fast-tick.miravo.yaml", yaml);
    await expectConfigValidationError(() => loadTemplate(path), path);
  });

  test("loadTwinModel throws ConfigNotFoundError for nonexistent file", async () => {
    await expect(loadAssetModel("/nonexistent/model.asset.yaml")).rejects.toThrow(
      ConfigNotFoundError,
    );
  });

  test("loadTemplate throws ConfigNotFoundError for nonexistent file", async () => {
    await expect(loadTemplate("/nonexistent/template.miravo.yaml")).rejects.toThrow(
      ConfigNotFoundError,
    );
  });

  test("rejects unsafe area and line names for namespace paths", async () => {
    const yaml = `
kind: MiravoTemplate
version: "1"
name: bad-path-names
areas:
  - name: production area
    lines:
      - name: line-1#
        assets:
          - model: test-motor
            count: 1
`;
    const path = await writeTmpFile("bad-path-names.miravo.yaml", yaml);

    await expect(loadTemplate(path)).rejects.toThrow(ConfigValidationError);
  });
});
