import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog } from "@miravo/core";
import {
  createCatalog,
  isTemplatePathLike,
  listCatalogTemplates,
  resolveTemplateIdentifier,
  resolveTemplateReference,
} from "./template-locator.ts";

const templateYaml = `kind: MiravoTemplate
version: "1"
name: Test Template
areas: []`;

const discoverableTemplateYaml = `kind: MiravoTemplate
version: "1"
name: Test Template
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: test-model
            count: 1
            variation: 0
`;

test("createCatalog uses default factory resolver", async () => {
  const catalog = createCatalog();

  await expect(catalog.resolveBuiltin("smart-factory")).resolves.toMatchObject({
    id: "smart-factory",
  });
});

test("isTemplatePathLike detects paths and template filenames", () => {
  expect(isTemplatePathLike("./plant.miravo.yaml")).toBe(true);
  expect(isTemplatePathLike("/tmp/plant")).toBe(true);
  expect(isTemplatePathLike("smart-factory.miravo.yaml")).toBe(true);
  expect(isTemplatePathLike("smart-factory")).toBe(false);
});

test("resolveTemplateIdentifier resolves namespace IDs that contain /", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-template-locator-"));
  const home = join(tmp, "home");
  const namespaceEnv = join(home, "templates", "acme", "line-a");
  await mkdir(namespaceEnv, { recursive: true });
  await Bun.write(join(namespaceEnv, "line-a.miravo.yaml"), templateYaml);

  try {
    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    await expect(resolveTemplateIdentifier("acme/line-a", catalog)).resolves.toBe(
      join(namespaceEnv, "line-a.miravo.yaml"),
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("resolveTemplateIdentifier treats an existing slash path as file system path", async () => {
  const root = await mkdtemp(join(tmpdir(), "miravo-template-path-"));
  const templateDir = join(root, "envs");
  await mkdir(templateDir, { recursive: true });
  await Bun.write(join(templateDir, "path-style.miravo.yaml"), templateYaml);

  try {
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    const templatePath = join(templateDir, "path-style.miravo.yaml");
    await expect(resolveTemplateIdentifier(templatePath, catalog)).resolves.toBe(templatePath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveTemplateIdentifier treats an existing relative slash path as a path", async () => {
  // realpath: macOS tmpdir is a /var -> /private/var symlink, and cwd reports the real path.
  const root = await realpath(await mkdtemp(join(tmpdir(), "miravo-template-path-")));
  const templateDir = join(root, "envs");
  await mkdir(templateDir, { recursive: true });
  await Bun.write(join(templateDir, "path-style.miravo.yaml"), templateYaml);
  const previousCwd = process.cwd();

  try {
    process.chdir(root);
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    await expect(resolveTemplateIdentifier("envs/path-style.miravo.yaml", catalog)).resolves.toBe(
      join(templateDir, "path-style.miravo.yaml"),
    );
  } finally {
    process.chdir(previousCwd);
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveTemplateReference carries bundle ids for catalog template bundles", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-template-ref-"));
  const home = join(tmp, "home");
  const namespaceEnv = join(home, "templates", "acme", "line-a");
  await mkdir(namespaceEnv, { recursive: true });
  await Bun.write(join(namespaceEnv, "line-a.miravo.yaml"), templateYaml);

  try {
    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    await expect(resolveTemplateReference("acme/line-a", catalog)).resolves.toEqual({
      path: join(namespaceEnv, "line-a.miravo.yaml"),
      templateId: "acme/line-a",
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("resolveTemplateReference carries bundle ids for catalog entry file paths", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-template-ref-entry-"));
  const home = join(tmp, "home");
  const namespaceEnv = join(home, "templates", "acme", "line-a");
  const entryPath = join(namespaceEnv, "line-a.miravo.yaml");
  await mkdir(namespaceEnv, { recursive: true });
  await Bun.write(entryPath, discoverableTemplateYaml);

  try {
    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    await expect(resolveTemplateReference(entryPath, catalog)).resolves.toEqual({
      path: entryPath,
      templateId: "acme/line-a",
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("resolveTemplateReference leaves raw file paths without synthetic template ids", async () => {
  const root = await mkdtemp(join(tmpdir(), "miravo-template-ref-file-"));
  const templatePath = join(root, "entry.miravo.yaml");
  await Bun.write(templatePath, templateYaml);

  try {
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    await expect(resolveTemplateReference(templatePath, catalog)).resolves.toEqual({
      path: templatePath,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("listCatalogTemplates skips invalid local template bundles and continues listing valid ones", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-template-locator-invalid-"));
  const home = join(tmp, "home");
  const goodRoot = join(home, "templates", "good-line");
  const badRoot = join(home, "templates", "bad-line");

  try {
    await mkdir(goodRoot, { recursive: true });
    await Bun.write(join(goodRoot, "good-line.miravo.yaml"), discoverableTemplateYaml);

    await mkdir(badRoot, { recursive: true });
    await Bun.write(
      join(badRoot, "bad-line.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Bad Line
areas: []`,
    );
    await Bun.write(
      join(badRoot, "extra.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Extra Line
areas: []`,
    );

    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: home });
    const templates = await listCatalogTemplates(catalog);

    const templateIds = templates.map((template) => template.id).sort();
    expect(templateIds).toContain("good-line");
    expect(templateIds).not.toContain("bad-line");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("resolveTemplateIdentifier accepts a bundle folder path like validate does", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-template-locator-"));
  const bundle = join(tmp, "ci-factory");
  await mkdir(bundle, { recursive: true });
  await Bun.write(join(bundle, "ci-factory.miravo.yaml"), templateYaml);

  try {
    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: join(tmp, "home") });
    await expect(resolveTemplateIdentifier(bundle, catalog)).resolves.toBe(
      join(bundle, "ci-factory.miravo.yaml"),
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("resolveTemplateIdentifier names the competing entry files when a folder has several", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "miravo-template-locator-"));
  const bundle = join(tmp, "two-entries");
  await mkdir(bundle, { recursive: true });
  await Bun.write(join(bundle, "a.miravo.yaml"), templateYaml);
  await Bun.write(join(bundle, "b.miravo.yaml"), templateYaml);

  try {
    const catalog = new ContentCatalog({ cwd: tmp, miravoHome: join(tmp, "home") });
    const error = await resolveTemplateIdentifier(bundle, catalog).then(
      () => null,
      (err: unknown) => err as { fix: string },
    );
    expect(error?.fix).toContain("Found: a.miravo.yaml, b.miravo.yaml.");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
