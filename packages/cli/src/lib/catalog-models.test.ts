import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { listCatalogModels, resolveCatalogModel } from "./catalog-models.ts";

const BUILTIN_MODEL = "centrifugal-pump";
const INVALID_TEMPLATE = `kind: MiravoTemplate
version: "1"
name: Broken Line
areas: []`;

test("listCatalogModels ignores malformed local template bundles but keeps built-in models", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-catalog-models-invalid-"));
  const home = join(tmp, "home");
  const brokenRoot = join(home, "templates", "broken-line");

  try {
    await mkdir(brokenRoot, { recursive: true });
    await Bun.write(join(brokenRoot, "broken-line.miravo.yaml"), `${INVALID_TEMPLATE}\n`);
    await Bun.write(join(brokenRoot, "extra.miravo.yaml"), `${INVALID_TEMPLATE}\n`);

    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    const models = await listCatalogModels(catalog);

    expect(models.some((model) => model.source === "builtin" && model.name === BUILTIN_MODEL)).toBe(
      true,
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("listCatalogModels returns one entry per model name", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-catalog-models-unique-"));
  const home = join(tmp, "home");
  const firstRoot = join(home, "templates", "first-line");
  const secondRoot = join(home, "templates", "second-line");

  try {
    await writeTemplateBundleRoot(firstRoot, "first-line", "shared-counter");
    await writeTemplateBundleRoot(secondRoot, "second-line", "shared-counter");

    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    const models = await listCatalogModels(catalog);
    const matches = models.filter((model) => model.name === "shared-counter");

    expect(matches).toHaveLength(1);
    expect(matches[0]?.bundleId).toBe("first-line");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("listCatalogModels prefers local models over built-in models with the same name", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-catalog-models-local-first-"));
  const home = join(tmp, "home");
  const bundleRoot = join(home, "templates", "local-pump");

  try {
    await writeTemplateBundleRoot(bundleRoot, "local-pump", BUILTIN_MODEL);

    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    const models = await listCatalogModels(catalog);
    const matches = models.filter((model) => model.name === BUILTIN_MODEL);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.source).toBe("personal");
    expect(matches[0]?.bundleId).toBe("local-pump");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("resolveCatalogModel skips malformed local template bundles and resolves built-in models", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-catalog-models-resolve-"));
  const home = join(tmp, "home");
  const brokenRoot = join(home, "templates", "broken-line");

  try {
    await mkdir(brokenRoot, { recursive: true });
    await Bun.write(join(brokenRoot, "broken-line.miravo.yaml"), `${INVALID_TEMPLATE}\n`);
    await Bun.write(join(brokenRoot, "extra.miravo.yaml"), `${INVALID_TEMPLATE}\n`);

    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    const builtinPath = await catalog.resolveBuiltinModel(BUILTIN_MODEL);
    const resolved = await resolveCatalogModel(catalog, BUILTIN_MODEL);

    expect(resolved.source).toBe("builtin");
    expect(resolved.path).toBe(builtinPath);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

async function writeTemplateBundleRoot(
  bundleRoot: string,
  bundleId: string,
  modelName: string,
): Promise<void> {
  await mkdir(bundleRoot, { recursive: true });
  await Bun.write(
    join(bundleRoot, `${bundleId}.miravo.yaml`),
    `kind: MiravoTemplate
version: "1"
name: ${bundleId}
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: ${modelName}
            count: 1
`,
  );
  await Bun.write(
    join(bundleRoot, `${modelName}.asset.yaml`),
    `schema_version: "2"
model:
  name: ${modelName}
members:
  value:
    kind: property
    data_type: Double
    access: read
    default: 0
`,
  );
}
