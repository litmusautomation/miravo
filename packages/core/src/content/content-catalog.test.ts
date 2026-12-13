import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ModelNotFoundError,
  TemplateBundleLayoutError,
  TemplateBundleNotFoundError,
  TemplateBundleSource,
} from "@miravo/shared";
import { ContentCatalog } from "./content-catalog.ts";

const TMP_ROOT = join(import.meta.dir, ".tmp-test-content-catalog");

const MINIMAL_ASSET_YAML = (name: string): string => `\
schema_version: "2"
model:
  name: ${name}
members:
  temperature:
    kind: variable
    data_type: Double
    access: read
    unit: "degC"
    generator:
      type: sine
      center: 50
      amplitude: 10
      period: 60
`;

const MINIMAL_TEMPLATE_YAML = (name: string, modelName = "test-pump"): string => `\
kind: MiravoTemplate
version: "1"
name: ${name}
namespace:
  prefix: test
areas:
  - name: area1
    lines:
      - name: line1
        assets:
          - model: ${modelName}
            count: 1
`;

async function writeFile(path: string, content: string): Promise<void> {
  const dir = path.substring(0, path.lastIndexOf("/"));
  await mkdir(dir, { recursive: true });
  await Bun.write(path, content);
}

async function writeEnv(root: string, id: string, title = "Test Template"): Promise<string> {
  await writeFile(join(root, `${id}.miravo.yaml`), MINIMAL_TEMPLATE_YAML(title));
  await writeFile(join(root, "test-pump.asset.yaml"), MINIMAL_ASSET_YAML("test-pump"));
  return root;
}

describe("ContentCatalog", () => {
  let miravoHomeDir: string;
  let cwdDir: string;

  beforeEach(async () => {
    await rm(TMP_ROOT, { recursive: true, force: true });
    miravoHomeDir = join(TMP_ROOT, "miravo-home");
    cwdDir = join(TMP_ROOT, "cwd");
    await mkdir(cwdDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(TMP_ROOT, { recursive: true, force: true });
  });

  test("resolves cwd before personal and builtin", async () => {
    await writeEnv(cwdDir, "smart-factory", "CWD Version");
    await writeEnv(
      join(miravoHomeDir, "templates", "smart-factory"),
      "smart-factory",
      "Personal Version",
    );

    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });
    const resolved = await catalog.resolveTemplateBundle("smart-factory");

    expect(resolved.source).toBe(TemplateBundleSource.Cwd);
    expect(resolved.entryPath).toBe(join(cwdDir, "smart-factory.miravo.yaml"));
  });

  test("resolves a bare name to a ./<name> bundle folder in cwd", async () => {
    const bundleRoot = await writeEnv(join(cwdDir, "packing"), "packing");
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveTemplateBundle("packing");

    expect(resolved.entryPath).toBe(join(bundleRoot, "packing.miravo.yaml"));
  });

  test("a personal bundle id wins over a same-named ./<name> cwd folder", async () => {
    await writeEnv(join(cwdDir, "line-a"), "line-a", "Folder Version");
    const personal = await writeEnv(join(miravoHomeDir, "templates", "line-a"), "line-a");
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveTemplateBundle("line-a");

    expect(resolved.source).toBe(TemplateBundleSource.Personal);
    expect(resolved.entryPath).toBe(join(personal, "line-a.miravo.yaml"));
  });

  test("a bundle path spelled through a symlink to MIRAVO_HOME is still personal", async () => {
    const bundleRoot = await writeEnv(join(miravoHomeDir, "templates", "line-a"), "line-a");
    const homeLink = join(TMP_ROOT, "home-link");
    await symlink(miravoHomeDir, homeLink);
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: homeLink });

    const resolved = await catalog.resolveTemplateBundle(await realpath(bundleRoot));

    expect(resolved.source).toBe(TemplateBundleSource.Personal);
    expect(resolved.id).toBe("line-a");
  });

  test("resolves personal template bundles", async () => {
    const bundleRoot = await writeEnv(join(miravoHomeDir, "templates", "line-a"), "line-a");
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveTemplateBundle("line-a");

    expect(resolved).toEqual({
      id: "line-a",
      source: TemplateBundleSource.Personal,
      bundleRoot: bundleRoot,
      entryPath: join(bundleRoot, "line-a.miravo.yaml"),
    });
  });

  test("resolves namespace template bundles by qualified id", async () => {
    const bundleRoot = await writeEnv(join(miravoHomeDir, "templates", "acme", "line-a"), "line-a");
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveTemplateBundle("acme/line-a");

    expect(resolved.id).toBe("acme/line-a");
    expect(resolved.source).toBe(TemplateBundleSource.Namespace);
    expect(resolved.bundleRoot).toBe(bundleRoot);
  });

  test("lists and resolves builtins", async () => {
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const builtins = await catalog.listBuiltins();
    const resolved = await catalog.resolveBuiltin("smart-factory");

    expect(builtins.map((bundle) => bundle.id).sort()).toEqual([
      "backup-power",
      "commercial-building",
      "district-heating",
      "pharma-cleanroom",
      "proveit-kestrel-pharma",
      "smart-factory",
      "water-treatment",
    ]);
    expect(resolved.source).toBe(TemplateBundleSource.Builtin);
    expect(resolved.entryPath.endsWith("smart-factory/smart-factory.miravo.yaml")).toBe(true);
  });

  test("summaries include referenced shared and sibling models, not unused files", async () => {
    const root = await writeEnv(join(miravoHomeDir, "templates", "mixed"), "mixed");
    await writeFile(
      join(root, "mixed.miravo.yaml"),
      MINIMAL_TEMPLATE_YAML("Mixed").replace(
        "count: 1",
        "count: 1\n          - model: centrifugal-pump\n            count: 1",
      ),
    );
    await writeFile(join(root, "unused.asset.yaml"), MINIMAL_ASSET_YAML("unused"));
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });
    const builtins = await catalog.listBuiltins();
    const smart = builtins.find((bundle) => bundle.id === "smart-factory");
    expect(smart?.models).toContain("centrifugal-pump");
    expect(smart?.modelCount).toBe(smart?.models.length);
    const bundles = await catalog.listTemplateBundles({ includeModels: true });
    expect(bundles.find((bundle) => bundle.id === "mixed")?.models).toEqual([
      "centrifugal-pump",
      "test-pump",
    ]);
  });

  test("resolveBuiltin is not shadowed by personal template bundle", async () => {
    await writeEnv(
      join(miravoHomeDir, "templates", "smart-factory"),
      "smart-factory",
      "Personal Version",
    );
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveBuiltin("smart-factory");

    expect(resolved.source).toBe(TemplateBundleSource.Builtin);
  });

  test("resolveTemplateBundle throws TemplateBundleNotFoundError", async () => {
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    await expect(catalog.resolveTemplateBundle("missing-env")).rejects.toBeInstanceOf(
      TemplateBundleNotFoundError,
    );
  });

  test("resolves a requested template bundle even when another template bundle is invalid", async () => {
    const bundleRoot = await writeEnv(join(miravoHomeDir, "templates", "line-a"), "line-a");
    await writeFile(
      join(miravoHomeDir, "templates", "bad-env", "one.miravo.yaml"),
      MINIMAL_TEMPLATE_YAML("One"),
    );
    await writeFile(
      join(miravoHomeDir, "templates", "bad-env", "two.miravo.yaml"),
      MINIMAL_TEMPLATE_YAML("Two"),
    );
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveTemplateBundle("line-a");

    expect(resolved.bundleRoot).toBe(bundleRoot);
    expect(resolved.source).toBe(TemplateBundleSource.Personal);
  });

  test("resolveModelInEnv prefers sibling overrides over built-in models", async () => {
    await writeFile(
      join(miravoHomeDir, "templates", "line-a", "line-a.miravo.yaml"),
      MINIMAL_TEMPLATE_YAML("Line A", "centrifugal-pump"),
    );
    const siblingPath = join(miravoHomeDir, "templates", "line-a", "centrifugal-pump.asset.yaml");
    await writeFile(siblingPath, MINIMAL_ASSET_YAML("centrifugal-pump"));
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveModelInBundle("line-a", "centrifugal-pump");

    expect(resolved).toEqual({ path: siblingPath, source: "sibling" });
  });

  test("resolveModelInEnv falls back to built-in shared models", async () => {
    await writeFile(
      join(miravoHomeDir, "templates", "line-a", "line-a.miravo.yaml"),
      MINIMAL_TEMPLATE_YAML("Line A", "centrifugal-pump"),
    );
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const resolved = await catalog.resolveModelInBundle("line-a", "centrifugal-pump");

    expect(resolved.source).toBe("builtin");
    expect(resolved.path.endsWith("models/centrifugal-pump.asset.yaml")).toBe(true);
  });

  test("resolveModelInEnv errors when sibling and built-in models are missing", async () => {
    await writeFile(
      join(miravoHomeDir, "templates", "line-a", "line-a.miravo.yaml"),
      MINIMAL_TEMPLATE_YAML("Line A", "missing-pump"),
    );
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    await expect(catalog.resolveModelInBundle("line-a", "missing-pump")).rejects.toBeInstanceOf(
      ModelNotFoundError,
    );
  });

  test("duplicate root .miravo.yaml files are layout errors", async () => {
    await writeFile(join(cwdDir, "one.miravo.yaml"), MINIMAL_TEMPLATE_YAML("One"));
    await writeFile(join(cwdDir, "two.miravo.yaml"), MINIMAL_TEMPLATE_YAML("Two"));
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    await expect(catalog.listTemplateBundles()).rejects.toBeInstanceOf(TemplateBundleLayoutError);
  });

  test("listTemplateBundles can omit model parsing", async () => {
    await writeFile(join(cwdDir, "line-a.miravo.yaml"), MINIMAL_TEMPLATE_YAML("Line A"));
    await writeFile(join(cwdDir, "wrong-name.asset.yaml"), MINIMAL_ASSET_YAML("test-pump"));
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const bundles = await catalog.listTemplateBundles({ includeModels: false });
    const lineAEnv = bundles.find((entry) => entry.id === "line-a");

    expect(lineAEnv).toBeDefined();
    expect(lineAEnv?.models).toEqual([]);
    expect(lineAEnv?.modelCount).toBe(0);
    expect(lineAEnv?.source).toBe(TemplateBundleSource.Cwd);
  });

  test("listResolvedTemplateBundles matches listTemplateBundles and skips invalid user bundles", async () => {
    await writeFile(join(cwdDir, "line-a.miravo.yaml"), MINIMAL_TEMPLATE_YAML("Line A"));
    await writeFile(
      join(miravoHomeDir, "templates", "broken", "broken.miravo.yaml"),
      "kind: MiravoTemplate\nversion: [",
    );
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });
    const skipped: string[] = [];
    const options = {
      skipInvalid: true,
      onSkippedTemplateBundle: (entry: { readonly bundleRoot: string }) =>
        skipped.push(entry.bundleRoot),
    };

    const summaries = await catalog.listTemplateBundles({ ...options, includeModels: false });
    const skippedBySummaries = [...skipped];
    skipped.length = 0;
    const resolved = await catalog.listResolvedTemplateBundles(options);

    expect(resolved.map((b) => [b.id, b.source, b.bundleRoot])).toEqual(
      summaries.map((b) => [b.id, b.source, b.path]),
    );
    expect(resolved.some((b) => b.source === TemplateBundleSource.Builtin)).toBe(true);
    expect(skipped).toEqual(skippedBySummaries);
    expect(skipped).toHaveLength(1);
  });

  test("listBuiltinModelRoots is the directory of the parsed built-in models", async () => {
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    const parsed = new Set((await catalog.listBuiltinModels()).map((m) => dirname(m.path)));

    expect(await catalog.listBuiltinModelRoots()).toEqual([...parsed]);
  });

  test("model filename must match model.name", async () => {
    await writeFile(join(cwdDir, "line-a.miravo.yaml"), MINIMAL_TEMPLATE_YAML("Line A"));
    await writeFile(join(cwdDir, "wrong-name.asset.yaml"), MINIMAL_ASSET_YAML("test-pump"));
    const catalog = new ContentCatalog({ cwd: cwdDir, miravoHome: miravoHomeDir });

    await expect(catalog.listTemplateBundleModels("line-a")).rejects.toBeInstanceOf(
      TemplateBundleLayoutError,
    );
  });
});
