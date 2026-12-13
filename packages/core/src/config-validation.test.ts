import { afterEach, describe, expect, test } from "bun:test";
import { ModelNotFoundError } from "@miravo/shared";
import {
  discoverModels,
  discoverTemplates,
  resolveModelPath,
  validateFullTemplate,
} from "./config-loader.ts";
import { createTmpFileUtils } from "./test-tmp-utils.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  `${import.meta.dir}/.tmp-test-discovery`,
);

afterEach(cleanupTmpDir);

async function expectTemplateError(templatePath: string, expected: string): Promise<void> {
  const result = await validateFullTemplate(templatePath, [tmpDir]);
  expect(result.valid).toBe(false);
  expect(result.issues.some((i) => i.severity === "error" && i.message.includes(expected))).toBe(
    true,
  );
}

const VALID_MODEL_YAML = `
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
faults:
  - name: overheat
    trigger: { rate_per_hour: 36 }
    effects: { rpm: { multiplier: 0.8 } }
lifecycle:
  stages:
    - name: new
      duration_hours: [100, 200]
      effects: {}
`;

const VALID_TEMPLATE_YAML = `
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

test.each([20, 31])("rejects model-bound template override %s", async (value) => {
  await writeTmpFile(
    "test-motor.asset.yaml",
    VALID_MODEL_YAML +
      `\nparameters:\n  setpoint: { type: float, default: 25, min: 23.5, max: 30 }\n`,
  );
  const path = await writeTmpFile(
    "bounds.miravo.yaml",
    `${VALID_TEMPLATE_YAML}            parameters: { setpoint: ${value} }\n`,
  );
  const result = await validateFullTemplate(path, [tmpDir]);
  expect(result.valid).toBe(false);
  expect(result.issues[0]?.message).toContain(`setpoint=${value}`);
  expect(result.issues[0]?.message).toContain(path);
  expect(result.issues[0]?.fix).toBe(
    "Set setpoint between 23.5 and 30 in areas[0].lines[0].assets[0].parameters.",
  );
});

test.each([
  { name: "count", value: 1.5, allowed: "safe integer" },
  { name: "enabled", value: 1, allowed: "numeric parameter" },
  { name: "missing", value: 1, allowed: "defined numeric parameter" },
])("validates override type for $name", async ({ name, value, allowed }) => {
  await writeTmpFile(
    "test-motor.asset.yaml",
    `${VALID_MODEL_YAML}\nparameters:\n  count: { type: int, default: 2 }\n  enabled: { type: bool, default: true }\n`,
  );
  const path = await writeTmpFile(
    "types.miravo.yaml",
    `${VALID_TEMPLATE_YAML}            parameters: { ${name}: ${value} }\n`,
  );
  const result = await validateFullTemplate(path, [tmpDir]);
  expect(result.valid).toBe(false);
  expect(result.issues).toHaveLength(1);
  expect(result.issues[0]?.message).toContain(allowed);
});

test.each([23.5, 30])("accepts inclusive model bound %s", async (value) => {
  await writeTmpFile(
    "test-motor.asset.yaml",
    `${VALID_MODEL_YAML}\nparameters:\n  setpoint: { type: float, default: 25, min: 23.5, max: 30 }\n`,
  );
  const path = await writeTmpFile(
    "valid.miravo.yaml",
    `${VALID_TEMPLATE_YAML}            parameters: { setpoint: ${value} }\n`,
  );
  const result = await validateFullTemplate(path, [tmpDir]);
  expect(result.valid).toBe(true);
  expect(result.issues).toEqual([]);
});

function wideModelYaml(memberCount: number): string {
  const members = Array.from(
    { length: memberCount },
    (_, index) => `  tag_${index + 1}:
    kind: variable
    data_type: Double
    access: read
    unit: pu
    generator:
      type: noise
      center: ${index}
      stddev: 1`,
  ).join("\n");

  return `
schema_version: "2"
model:
  name: wide-model
members:
${members}
`;
}

describe("discoverModels", () => {
  test("discovers valid .asset.yaml files in a directory", async () => {
    await writeTmpFile("test-motor.asset.yaml", VALID_MODEL_YAML);
    await writeTmpFile("not-a-model.txt", "hello");

    const models = await discoverModels(tmpDir);

    expect(models).toHaveLength(1);
    expect(models[0]?.name).toBe("test-motor");
    expect(models[0]?.memberCount).toBe(1);
    expect(models[0]?.faultCount).toBe(1);
    expect(models[0]?.hasLifecycle).toBe(true);
    expect(models[0]?.path).toContain("test-motor.asset.yaml");
  });

  test("skips invalid model files", async () => {
    await writeTmpFile("good.asset.yaml", VALID_MODEL_YAML);
    await writeTmpFile("bad.asset.yaml", "not: valid: yaml: [");

    const models = await discoverModels(tmpDir);

    expect(models).toHaveLength(1);
    expect(models[0]?.name).toBe("test-motor");
  });

  test("populates description when model has one", async () => {
    const modelWithDesc = `
schema_version: "2"
model:
  name: described-motor
  description: "A motor with a description"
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
    await writeTmpFile("described-motor.asset.yaml", modelWithDesc);

    const models = await discoverModels(tmpDir);
    const found = models.find((m) => m.name === "described-motor");

    expect(found).toBeDefined();
    expect(found?.description).toBe("A motor with a description");
  });

  test("returns empty array for empty directory", async () => {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(tmpDir, { recursive: true });

    const models = await discoverModels(tmpDir);
    expect(models).toEqual([]);
  });
});

describe("discoverTemplates", () => {
  test("discovers valid .miravo.yaml files in a directory", async () => {
    await writeTmpFile("factory.miravo.yaml", VALID_TEMPLATE_YAML);

    const templates = await discoverTemplates(tmpDir);

    expect(templates).toHaveLength(1);
    expect(templates[0]?.id).toBe("factory");
    expect(templates[0]?.name).toBe("Test Factory");
    expect(templates[0]?.areaCount).toBe(1);
    expect(templates[0]?.assetAssignmentCount).toBe(1);
    expect(templates[0]?.uniqueModelCount).toBe(1);
    expect(templates[0]?.totalAssetCount).toBe(2);
  });

  test("populates description, uniqueModelCount, and totalAssetCount", async () => {
    const templateWithDesc = `
kind: MiravoTemplate
version: "1"
name: Described Factory
description: "A factory with a description"
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: motor-a
            count: 3
          - model: motor-b
            count: 2
`;
    await writeTmpFile("described.miravo.yaml", templateWithDesc);

    const templates = await discoverTemplates(tmpDir);
    const found = templates.find((t) => t.name === "Described Factory");

    expect(found).toBeDefined();
    expect(found?.id).toBe("described");
    expect(found?.description).toBe("A factory with a description");
    expect(found?.uniqueModelCount).toBe(2);
    expect(found?.totalAssetCount).toBe(5);
  });

  test("skips invalid template files", async () => {
    await writeTmpFile("good.miravo.yaml", VALID_TEMPLATE_YAML);
    await writeTmpFile("bad.miravo.yaml", "invalid yaml [");

    const templates = await discoverTemplates(tmpDir);
    expect(templates).toHaveLength(1);
  });
});

describe("resolveModelPath", () => {
  test("resolves model in first search path", async () => {
    await writeTmpFile("test-motor.asset.yaml", VALID_MODEL_YAML);

    const path = await resolveModelPath("test-motor", [tmpDir]);

    expect(path).toContain("test-motor.asset.yaml");
  });

  test("throws ModelNotFoundError when model does not exist", async () => {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(tmpDir, { recursive: true });

    await expect(resolveModelPath("nonexistent", [tmpDir])).rejects.toThrow(ModelNotFoundError);
  });
});

describe("validateFullTemplate — duplicate names", () => {
  test("duplicate area names report an error", async () => {
    const templateYaml = `
kind: MiravoTemplate
version: "1"
name: Dup Areas
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: test-motor
            count: 1
  - name: production
    lines:
      - name: line-2
        assets:
          - model: test-motor
            count: 1
`;
    await writeTmpFile("test-motor.asset.yaml", VALID_MODEL_YAML);
    const templatePath = await writeTmpFile("dup-areas.miravo.yaml", templateYaml);

    await expectTemplateError(templatePath, "production");
  });

  test("duplicate line names within same area report an error", async () => {
    const templateYaml = `
kind: MiravoTemplate
version: "1"
name: Dup Lines
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: test-motor
            count: 1
      - name: line-1
        assets:
          - model: test-motor
            count: 1
`;
    await writeTmpFile("test-motor.asset.yaml", VALID_MODEL_YAML);
    const templatePath = await writeTmpFile("dup-lines.miravo.yaml", templateYaml);

    await expectTemplateError(templatePath, "line-1");
  });
});

describe("validateFullTemplate", () => {
  test("valid template with all models present passes validation", async () => {
    await writeTmpFile("test-motor.asset.yaml", VALID_MODEL_YAML);
    const templatePath = await writeTmpFile("factory.miravo.yaml", VALID_TEMPLATE_YAML);

    const result = await validateFullTemplate(templatePath);

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  test("reports an unknown model alongside schema errors in one run", async () => {
    await writeTmpFile("test-motor.asset.yaml", VALID_MODEL_YAML);
    const templatePath = await writeTmpFile(
      "broken.miravo.yaml",
      `
kind: MiravoTemplate
version: "1"
name: Broken
bogus_key: 1
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: test-motr
            count: 1
          - model: test-motor
            count: 1
`,
    );

    const result = await validateFullTemplate(templatePath, [tmpDir]);

    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.message.includes("bogus_key"))).toBe(true);
    const unknown = result.issues.filter((i) => i.message.includes("referenced in template"));
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.message).toBe(
      'Model "test-motr" referenced in template but not found. Did you mean "test-motor"?',
    );
    expect(unknown[0]?.line).toBe(11);
  });

  test("template limits allow referenced models above default member cap", async () => {
    await writeTmpFile("wide-model.asset.yaml", wideModelYaml(1_000));
    const templatePath = await writeTmpFile(
      "wide-factory.miravo.yaml",
      `
kind: MiravoTemplate
version: "1"
name: Wide Factory
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: wide-model
            count: 100
settings:
  limits:
    max_members_per_model: 1000
    max_asset_count: 100
`,
    );

    const result = await validateFullTemplate(templatePath, [tmpDir]);

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  test("template validation rejects referenced models above configured member cap", async () => {
    await writeTmpFile("wide-model.asset.yaml", wideModelYaml(257));
    const templatePath = await writeTmpFile(
      "wide-factory.miravo.yaml",
      `
kind: MiravoTemplate
version: "1"
name: Wide Factory
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: wide-model
            count: 1
settings:
  limits:
    max_members_per_model: 256
`,
    );

    const result = await validateFullTemplate(templatePath, [tmpDir]);

    expect(result.valid).toBe(false);
    const wideModelErrors = result.issues.filter(
      (issue) => issue.severity === "error" && issue.file?.endsWith("wide-model.asset.yaml"),
    );
    expect(wideModelErrors.length).toBeGreaterThan(0);
  });

  test("template referencing missing model reports error", async () => {
    const templateYaml = `
kind: MiravoTemplate
version: "1"
name: Bad Factory
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: missing-model
            count: 1
`;
    const templatePath = await writeTmpFile("bad-factory.miravo.yaml", templateYaml);

    const result = await validateFullTemplate(templatePath, [tmpDir]);

    expect(result.valid).toBe(false);
    expect(result.issues.length).toBeGreaterThanOrEqual(1);
    expect(result.issues[0]?.severity).toBe("error");
    expect(result.issues[0]?.message).toContain("missing-model");
  });

  test("invalid template file itself reports error", async () => {
    const templatePath = await writeTmpFile("broken.miravo.yaml", "not valid yaml [");

    const result = await validateFullTemplate(templatePath);

    expect(result.valid).toBe(false);
    expect(result.issues.length).toBeGreaterThanOrEqual(1);
  });

  test("template with invalid model file reports error", async () => {
    await writeTmpFile(
      "bad-motor.asset.yaml",
      `
schema_version: "2"
model:
  name: bad-motor
members: {}
`,
    );
    const templateYaml = `
kind: MiravoTemplate
version: "1"
name: Factory
areas:
  - name: production
    lines:
      - name: line-1
        assets:
          - model: bad-motor
            count: 1
`;
    const templatePath = await writeTmpFile("factory.miravo.yaml", templateYaml);

    const result = await validateFullTemplate(templatePath, [tmpDir]);

    expect(result.valid).toBe(false);
    expect(result.issues[0]?.severity).toBe("error");
    expect(result.issues[0]?.file).toEndWith("bad-motor.asset.yaml");
  });
});

describe("template input bindings", () => {
  const SOURCE_MODEL_YAML = `
schema_version: "2"
model:
  name: heat-source
members:
  supply_temp:
    kind: variable
    data_type: Double
    access: read
    generator: { type: noise, center: 80, stddev: 1 }
  label:
    kind: property
    data_type: String
    access: read
    default: "boiler"
`;
  const READER_MODEL_YAML = `
schema_version: "2"
model:
  name: heat-reader
inputs:
  feed: { default: 70, unit: degC }
members:
  seen:
    kind: variable
    data_type: Double
    access: read
    generator:
      type: weighted-sum
      bias: 0
      terms: [{ weight: 1, input: { port: feed } }]
`;
  const templateWith = (readerInputs: string): string => `
kind: MiravoTemplate
version: "1"
name: Bound
areas:
  - name: plant
    lines:
      - name: boilers
        assets:
          - { model: heat-source, id: boiler-001 }
      - name: customers
        assets:
          - { model: heat-reader, id: reader-001, inputs: { ${readerInputs} } }
`;

  async function validate(readerInputs: string) {
    await writeTmpFile("heat-source.asset.yaml", SOURCE_MODEL_YAML);
    await writeTmpFile("heat-reader.asset.yaml", READER_MODEL_YAML);
    const path = await writeTmpFile("bound.miravo.yaml", templateWith(readerInputs));
    return { path, result: await validateFullTemplate(path, [tmpDir]) };
  }

  test("a binding to an explicit asset's numeric member is valid", async () => {
    const { result } = await validate("feed: { asset: boiler-001, member: supply_temp }");
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  test("self-binding is valid (previous-substep feedback)", async () => {
    const { result } = await validate("feed: { asset: reader-001, member: seen }");
    expect(result.issues).toEqual([]);
  });

  test.each([
    [
      "an undeclared port",
      "bogus: { asset: boiler-001, member: supply_temp }",
      'model "heat-reader" has no input port "bogus"',
      "inputs.bogus",
      "Bind one of: feed",
    ],
    [
      "an unknown source asset",
      "feed: { asset: ghost-001, member: supply_temp }",
      'source asset "ghost-001" is not an asset id in this template',
      "inputs.feed",
      "boiler-001",
    ],
    [
      "an unknown source member",
      "feed: { asset: boiler-001, member: nope }",
      'asset "boiler-001" (heat-source) has no member "nope"',
      "inputs.feed",
      'numeric member of model "heat-source"',
    ],
    [
      "a non-numeric source member",
      "feed: { asset: boiler-001, member: label }",
      'member "label" of "boiler-001" has data_type "String"',
      "inputs.feed",
      "Bind a numeric member",
    ],
  ])("rejects %s", async (_name, inputs, message, pathPart, fix) => {
    const { path, result } = await validate(inputs);
    const issue = result.issues.find((i) => i.severity === "error");

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(issue?.message).toContain(message);
    expect(issue?.message).toContain(`${path}`);
    expect(issue?.message).toContain(`areas[0].lines[1].assets[0].${pathPart}`);
    expect(issue?.fix).toContain(fix);
  });

  test("a model that reads an undeclared port fails validation naming the member", async () => {
    await writeTmpFile("heat-source.asset.yaml", SOURCE_MODEL_YAML);
    await writeTmpFile(
      "heat-reader.asset.yaml",
      READER_MODEL_YAML.replace("inputs:\n  feed: { default: 70, unit: degC }\n", ""),
    );
    const path = await writeTmpFile("bound.miravo.yaml", templateWith(""));
    const result = await validateFullTemplate(path, [tmpDir]);

    expect(result.valid).toBe(false);
    expect(result.issues[0]?.file).toEndWith("heat-reader.asset.yaml");
    expect(result.issues[0]?.message).toContain(
      'reads input port "feed", but "feed" is not declared',
    );
  });
});

describe("plant-flow checks run at validate, as they do at start", () => {
  const MACHINE = `
schema_version: "2"
model:
  name: machine
members:
  alarm:
    kind: variable
    data_type: Boolean
    access: read
faults:
  - name: seized
    trigger: { rate_per_hour: 0 }
    effects: {}
    production_effect: stop
`;
  const flowTemplate = (hold: string, extraModel = "") =>
    `kind: MiravoTemplate
version: "1"
name: flow-validate
areas:
  - name: area
    lines:
      - name: line
        assets:
          - { model: machine, id: src1 }
          - { model: machine, id: room1 }
flows:
  - name: plant
    products: [{ code: A, id: 1, name: Alpha, lot_prefix: AL }]
    schedule: [{ product: A, lots: 1 }]
    stages:
      - { id: src, mode: batch, stations: [src1], cycle_s: 10, emit: 10, unit: kg }
      - { id: room, mode: hold, stations: [room1], from: [src], buffer: { capacity: 100 }, dwell_s: 60, capacity: 100, unit: kg${hold} }
${extraModel}`;

  test("accepts a cure control that names a real fault and alarm", async () => {
    await writeTmpFile("machine.asset.yaml", MACHINE);
    const path = await writeTmpFile(
      "flow.miravo.yaml",
      flowTemplate(", control: { faults: [seized], member: alarm }"),
    );
    const result = await validateFullTemplate(path, [tmpDir]);
    expect(result.issues).toEqual([]);
  });

  test("rejects a cure control fault the room model lacks, with the faults to use", async () => {
    await writeTmpFile("machine.asset.yaml", MACHINE);
    const path = await writeTmpFile(
      "flow.miravo.yaml",
      flowTemplate(", control: { faults: [seezed] }"),
    );
    await expectTemplateError(path, "watches fault 'seezed'");
    const result = await validateFullTemplate(path, [tmpDir]);
    expect(result.issues.find((i) => i.message.includes("seezed"))?.fix).toContain("seized");
  });

  test("rejects a seed larger than the hold and a model that declares an injected member", async () => {
    await writeTmpFile(
      "machine.asset.yaml",
      `${MACHINE}  - name: unused\n    trigger: { rate_per_hour: 0 }\n    effects: {}\n`.replace(
        "members:",
        "members:\n  lot_id:\n    kind: variable\n    data_type: String\n    access: read",
      ),
    );
    const path = await writeTmpFile(
      "flow.miravo.yaml",
      flowTemplate(", seed: { lots: 5, units_per_lot: 100 }"),
    );
    await expectTemplateError(path, "seed of hold 'room' exceeds its capacity");
    await expectTemplateError(path, "already declares 'lot_id'");
  });
});
