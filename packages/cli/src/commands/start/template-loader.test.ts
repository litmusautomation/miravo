import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import {
  buildCatalogTemplates,
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
  registerCatalogModelFromCatalog,
} from "./template-loader.ts";

let testRoot: string;
let cwd: string;
let miravoHome: string;

beforeEach(async () => {
  testRoot = await mkdtemp(join(tmpdir(), "miravo-template-loader-test-"));
  cwd = join(testRoot, "cwd");
  miravoHome = join(testRoot, "home");
  await mkdir(cwd, { recursive: true });
  await writePersonalTemplateBundle("local-line");
});

afterEach(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

describe("runtime template loader", () => {
  test("catalog templates are listed per request from personal template bundles", async () => {
    const catalog = new ContentCatalog({ cwd, miravoHome });

    const templates = await buildCatalogTemplates(catalog);

    const local = templates.find((template) => template.id === "local-line");
    expect(local?.source).toBe("personal");
    expect(local?.models).toEqual(["test-pump"]);
    expect(local?.assetCount).toBe(1);
  });

  test("runtime loader launches a personal template bundle from the resolver map", async () => {
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    const loader = createRuntimeTemplateLoader(map);
    const run = loader("local-line", engine.runtime, new Map());

    expect(run).toMatchObject({
      templateId: "local-line",
      templateName: "Local Line",
      templatePath: join(miravoHome, "templates", "local-line", "local-line.miravo.yaml"),
      assetIds: ["local-line-pump-001"],
      models: ["test-pump"],
      areas: [{ name: "area", lines: ["line"] }],
    });
    expect(run.entryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(engine.runtime.getAsset("local-line-pump-001")?.templateId).toBe("local-line");
    expect(engine.runtime.getModel("test-pump")).toBeDefined();
  });

  test("runtime loader propagates protocol scope into spawned assets", async () => {
    await writeScopedTemplateBundleRoot(join(miravoHome, "templates", "scoped-line"));
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    const loader = createRuntimeTemplateLoader(map);
    const run = loader("scoped-line", engine.runtime, new Map());

    const asset = engine.runtime.getAsset(run.assetIds[0] ?? "");
    expect(asset?.protocolScope).toEqual(["modbus"]);
  });

  test("runtime loader refuses out-of-bounds parameters and spawns nothing", async () => {
    const bundleRoot = join(miravoHome, "templates", "bounded-line");
    await mkdir(bundleRoot, { recursive: true });
    await Bun.write(
      join(bundleRoot, "bounded-line.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Bounded Line
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: bounded-pump
            parameters: { rated_flow: 500 }
`,
    );
    await Bun.write(
      join(bundleRoot, "bounded-pump.asset.yaml"),
      `schema_version: "2"
model:
  name: bounded-pump
parameters:
  rated_flow: { type: float, default: 100, min: 10, max: 200 }
members:
  status:
    kind: property
    data_type: String
    access: read
    default: idle
`,
    );
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    const loader = createRuntimeTemplateLoader(map);

    expect(() => loader("bounded-line", engine.runtime, new Map())).toThrow("rated_flow=500");
    expect(engine.runtime.getAssets().size).toBe(0);
  });

  test("runtime loader uses canonical env ids for entry file paths", async () => {
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    const loader = createRuntimeTemplateLoader(map);
    const run = loader(
      join(miravoHome, "templates", "local-line", "local-line.miravo.yaml"),
      engine.runtime,
      new Map(),
    );

    expect(run.assetIds[0]).toBe("local-line-pump-001");
  });

  test("catalog listing deduplicates shadowed sources; runtime map keeps highest-precedence", async () => {
    await writePersonalTemplateBundle("smart-factory");
    const catalog = new ContentCatalog({ cwd, miravoHome });

    const templates = await buildCatalogTemplates(catalog);
    const map = await buildRuntimeTemplateBundleMap(catalog);

    const smartFactories = templates.filter((template) => template.id === "smart-factory");
    expect(smartFactories).toHaveLength(1);
    expect(smartFactories[0]?.source).toBe("personal");
    expect(map.get("smart-factory")?.source).toBe("personal");
  });

  test("runtime loader launches the selected duplicate-id source", async () => {
    await writePersonalTemplateBundle("smart-factory");
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    const loader = createRuntimeTemplateLoader(map);
    const run = loader("smart-factory", engine.runtime, new Map());

    expect(run.templateName).toBe("Local Line");
    expect(run.models).toEqual(["test-pump"]);
    expect(engine.runtime.getModel("test-pump")).toBeDefined();
    expect(engine.runtime.getModel("cnc-spindle")).toBeUndefined();
  });

  test("a raw template file is identified by the slug of its name", async () => {
    const dir = join(testRoot, "loose");
    await writeTemplateBundleRoot(dir, "entry", { templateName: "Line A Demo" });
    await Bun.write(
      join(dir, "other.miravo.yaml"),
      await Bun.file(join(dir, "entry.miravo.yaml")).text(),
    );
    const engine = createTestEngine();
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const loader = createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog));

    const run = loader(join(dir, "entry.miravo.yaml"), engine.runtime, new Map());

    expect(run.templateId).toBe("line-a-demo");
    expect(run.assetIds).toEqual(["line-a-demo-pump-001"]);
  });

  test("the only template in a folder is a local bundle identified by its file stem", async () => {
    await writeTemplateBundleRoot(join(testRoot, "stdin-like"), "entry", {
      templateName: "Line A Demo",
    });
    const engine = createTestEngine();
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const loader = createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog));

    const run = loader(
      join(testRoot, "stdin-like", "entry.miravo.yaml"),
      engine.runtime,
      new Map(),
    );

    expect(run.templateId).toBe("entry");
    expect(run.assetIds).toEqual(["entry-pump-001"]);
  });

  test("a template loads once: a second load, or a local bundle with the same id, is refused", async () => {
    await writeTemplateBundleRoot(join(testRoot, "elsewhere", "local-line"), "local-line");
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const engine = createTestEngine();
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    const refusal =
      "Template 'local-line' is already loaded. Unload it, or give your bundle a different id.";

    const first = await engine.execute({ type: "loadTemplate", templatePath: "local-line" });
    expect(first.success).toBe(true);
    const again = await engine.execute({ type: "loadTemplate", templatePath: "local-line" });
    const shadow = await engine.execute({
      type: "loadTemplate",
      templatePath: join(testRoot, "elsewhere", "local-line"),
    });

    expect([again.success, again.error]).toEqual([false, refusal]);
    expect(shadow.success).toBe(false);
    expect(shadow.error).toContain("resolves to the same id");
    expect(shadow.error).toContain(join(testRoot, "elsewhere", "local-line"));
    expect(shadow.error).toContain("collide after normalization");
    for (let i = 0; i < 3; i++) engine.scheduler.tick();
    expect(engine.runtime.getAssetCount()).toBe(1);
    expect(engine.runtime.getModel("test-pump")).toBeDefined();
  });

  test("a catalog bundle reached through a symlinked path keeps its bundle id", async () => {
    await writeTemplateBundleRoot(join(miravoHome, "templates", "packaging"), "packaging", {
      templateName: "Bottle Packaging",
    });
    await symlink(join(miravoHome, "templates", "packaging"), join(testRoot, "alias"));
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const engine = createTestEngine();
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );

    const first = await engine.execute({ type: "loadTemplate", templatePath: "packaging" });
    const alias = await engine.execute({
      type: "loadTemplate",
      templatePath: join(testRoot, "alias", "packaging.miravo.yaml"),
    });

    expect(first.success).toBe(true);
    expect([alias.success, alias.error]).toEqual([
      false,
      "Template 'packaging' is already loaded. Unload it, or give your bundle a different id.",
    ]);
  });

  test("runtime loader accepts relative template bundle folder paths", async () => {
    await writeTemplateBundleRoot(join(testRoot, "relative-line"), "relative-line");
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });
    const previousCwd = process.cwd();

    try {
      process.chdir(testRoot);
      const loader = createRuntimeTemplateLoader(map);
      const run = loader("./relative-line", engine.runtime, new Map());

      expect(run.templateName).toBe("Local Line");
      expect(run.assetIds).toHaveLength(1);
      expect(run.assetIds[0]).toBe("relative-line-pump-001");
      expect(engine.runtime.getModel("test-pump")).toBeDefined();
    } finally {
      process.chdir(previousCwd);
    }
  });

  test("catalog templates skip invalid local template bundles and keep valid entries", async () => {
    const badRoot = join(miravoHome, "templates", "broken-line");
    await mkdir(badRoot, { recursive: true });
    await Bun.write(
      join(badRoot, "broken-line.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Broken Line
areas: []`,
    );
    await Bun.write(
      join(badRoot, "extra.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Extra Line
areas: []`,
    );

    const catalog = new ContentCatalog({ cwd, miravoHome });
    const templates = await buildCatalogTemplates(catalog);

    expect(templates.some((t) => t.id === "broken-line")).toBe(false);
    expect(templates.some((t) => t.id === "local-line")).toBe(true);
    expect(templates.find((t) => t.id === "local-line")?.source).toBe("personal");
  });

  test("runtime loader ignores broken local template bundles when building runtime map", async () => {
    const brokenRoot = join(miravoHome, "templates", "broken-line");
    await mkdir(brokenRoot, { recursive: true });
    await Bun.write(
      join(brokenRoot, "broken-line.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Broken Line
areas: []`,
    );
    await Bun.write(
      join(brokenRoot, "extra.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Extra Line
areas: []`,
    );

    const catalog = new ContentCatalog({ cwd, miravoHome });
    const warnings: string[] = [];

    const map = await buildRuntimeTemplateBundleMap(catalog, {
      onInvalidTemplateBundle: (message) => {
        warnings.push(message);
      },
    });

    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("Skipping personal template bundle");
    expect(warnings[0]).toContain("broken-line");
    expect(map.has("local-line")).toBe(true);
    expect(map.has("broken-line")).toBe(false);
  });

  test("runtime loader tolerates local template bundles with orphan/tied model issues", async () => {
    const weirdRoot = join(miravoHome, "templates", "weird-line");
    await mkdir(weirdRoot, { recursive: true });
    await Bun.write(
      join(weirdRoot, "weird-line.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Weird Line
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: test-pump
            count: 1
            variation: 0
`,
    );
    await Bun.write(
      join(weirdRoot, "wrong-name.asset.yaml"),
      `schema_version: "2"
model:
  name: some-other-name
members:
  status:
    kind: property
    data_type: String
    access: read
    default: idle
`,
    );

    const catalog = new ContentCatalog({ cwd, miravoHome });
    const warnings: string[] = [];
    const map = await buildRuntimeTemplateBundleMap(catalog, {
      onInvalidTemplateBundle: (message) => {
        warnings.push(message);
      },
    });

    expect(warnings).toEqual([]);
    expect(map.has("weird-line")).toBe(true);
    expect(map.has("local-line")).toBe(true);
  });

  test("runtime loader launches built-in template bundles with shared built-in model roots", async () => {
    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const listed = (await buildCatalogTemplates(catalog)).find((t) => t.id === "water-treatment");
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    const loader = createRuntimeTemplateLoader(map);
    const run = loader("water-treatment", engine.runtime, new Map());

    expect(run.templateName).toBe("Water Treatment Plant");
    expect(run.assetIds.length).toBeGreaterThan(0);
    expect(run.assetIds).toHaveLength(listed?.assetCount ?? -1);
    expect(engine.runtime.getModel("centrifugal-pump")).toBeDefined();
  });

  test("catalog model registration resolves personal models with template limits", async () => {
    const bundleRoot = join(miravoHome, "templates", "wide-line");
    await mkdir(bundleRoot, { recursive: true });
    await Bun.write(
      join(bundleRoot, "wide-line.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Wide Line
settings:
  limits:
    max_members_per_model: 1001
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: wide-pump
            count: 1
            variation: 0
`,
    );
    await Bun.write(join(bundleRoot, "wide-pump.asset.yaml"), buildWideModel("wide-pump", 1001));

    const catalog = new ContentCatalog({ cwd, miravoHome });
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    await registerCatalogModelFromCatalog(catalog, engine.runtime, "wide-pump");

    expect(engine.runtime.getModel("wide-pump")).toBeDefined();
  });

  test("runtime loader resolves built-in models for path-like template bundles", async () => {
    const bundleRoot = join(miravoHome, "templates", "builtin-dependent");
    await writeTemplateBundleRootWithoutModels(bundleRoot, "builtin-dependent", "centrifugal-pump");

    const catalog = new ContentCatalog({ cwd, miravoHome });
    const map = await buildRuntimeTemplateBundleMap(catalog);
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });

    const loader = createRuntimeTemplateLoader(map);
    const run = loader(bundleRoot, engine.runtime, new Map());

    expect(run.templateName).toBe("Builtin Dependent");
    expect(run.models).toEqual(["centrifugal-pump"]);
    expect(engine.runtime.getModel("centrifugal-pump")).toBeDefined();
  });
});

function createTestEngine() {
  return createEngine({
    factoryName: "test-sim",
    seed: 42,
    tickIntervalMs: 1000,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
}

async function writePersonalTemplateBundle(bundleId: string): Promise<void> {
  const bundleRoot = join(miravoHome, "templates", bundleId);
  await writeTemplateBundleRoot(bundleRoot, bundleId);
}

async function writeTemplateBundleRoot(
  bundleRoot: string,
  bundleId: string,
  options: { readonly templateName?: string | undefined } = {},
): Promise<void> {
  await mkdir(bundleRoot, { recursive: true });
  await Bun.write(
    join(bundleRoot, `${bundleId}.miravo.yaml`),
    `kind: MiravoTemplate
version: "1"
name: ${options.templateName ?? "Local Line"}
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: test-pump
            count: 1
            variation: 0
`,
  );
  await Bun.write(
    join(bundleRoot, "test-pump.asset.yaml"),
    `schema_version: "2"
model:
  name: test-pump
members:
  status:
    kind: property
    data_type: String
    access: read
    default: idle
`,
  );
}

function buildWideModel(modelName: string, memberCount: number): string {
  const members = Array.from({ length: memberCount }, (_, index) => {
    return `  value_${index}:
    kind: variable
    data_type: Double
    access: read
    generator:
      type: noise
      center: ${index}
      stddev: 1`;
  }).join("\n");

  return `schema_version: "2"
model:
  name: ${modelName}
members:
${members}
`;
}

async function writeScopedTemplateBundleRoot(bundleRoot: string): Promise<void> {
  await mkdir(bundleRoot, { recursive: true });
  await Bun.write(
    join(bundleRoot, "scoped-line.miravo.yaml"),
    `kind: MiravoTemplate
version: "1"
name: Scoped Line
protocols:
  mqtt: {}
  modbus: {}
areas:
  - name: area
    lines:
      - name: line
        protocol_scope: [modbus]
        assets:
          - model: test-pump
            count: 1
            variation: 0
`,
  );
  await Bun.write(
    join(bundleRoot, "test-pump.asset.yaml"),
    `schema_version: "2"
model:
  name: test-pump
members:
  status:
    kind: property
    data_type: String
    access: read
    default: idle
`,
  );
}

async function writeTemplateBundleRootWithoutModels(
  bundleRoot: string,
  bundleId: string,
  modelName: string,
): Promise<void> {
  await mkdir(bundleRoot, { recursive: true });
  await Bun.write(
    join(bundleRoot, `${bundleId}.miravo.yaml`),
    `kind: MiravoTemplate
version: "1"
name: Builtin Dependent
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: ${modelName}
            count: 1
            variation: 0
`,
  );
}
