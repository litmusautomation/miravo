import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

let root: string;
let bundle: string;

async function writeBundle(status: string, stem = "reload-line", id = "pump-001"): Promise<void> {
  const dir = join(root, stem);
  await mkdir(dir, { recursive: true });
  await Bun.write(
    join(dir, `${stem}.miravo.yaml`),
    `kind: MiravoTemplate
version: "1"
name: ${stem}
areas:
  - name: area
    lines:
      - name: line
        assets:
          - { model: reload-pump, id: ${id} }
`,
  );
  await Bun.write(
    join(dir, "reload-pump.asset.yaml"),
    `schema_version: "2"
model:
  name: reload-pump
members:
  status:
    kind: property
    data_type: String
    access: read
    default: ${status}
`,
  );
}

async function engineWithLoader() {
  const engine = createEngine({
    factoryName: "reload-test",
    seed: 42,
    tickIntervalMs: 1000,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
  const catalog = new ContentCatalog({ cwd: join(root, "cwd"), miravoHome: join(root, "home") });
  engine.setTemplateLoader(
    createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
  );
  return engine;
}

const statusDefault = (engine: Awaited<ReturnType<typeof engineWithLoader>>): unknown =>
  engine.runtime.getModel("reload-pump")?.membersByName.get("status")?.defaultValue;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "miravo-reload-test-"));
  bundle = join(root, "reload-line");
  await mkdir(join(root, "cwd"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("reloading a template with its own model", () => {
  test("a template unloaded and loaded again runs its changed model file", async () => {
    await writeBundle("first");
    const engine = await engineWithLoader();
    expect((await engine.execute({ type: "loadTemplate", templatePath: bundle })).success).toBe(
      true,
    );
    expect(statusDefault(engine)).toBe("first");

    await engine.execute({ type: "unloadTemplate", templateId: "reload-line" });
    await writeBundle("second");
    const again = await engine.execute({ type: "loadTemplate", templatePath: bundle });
    expect(again.success).toBe(true);
    expect(statusDefault(engine)).toBe("second");
  });

  test("a changed model that running assets use is refused, and they keep their model", async () => {
    await writeBundle("first");
    const engine = await engineWithLoader();
    await engine.execute({ type: "loadTemplate", templatePath: bundle });
    await writeBundle("second", "other-line", "pump-002");
    const refused = await engine.execute({
      type: "loadTemplate",
      templatePath: join(root, "other-line"),
    });
    expect(refused.success).toBe(false);
    expect(refused.error).toContain('Model "reload-pump"');
    expect(refused.error).toContain("differs from the one 1 running asset(s) use");
    expect(statusDefault(engine)).toBe("first");
  });
});
