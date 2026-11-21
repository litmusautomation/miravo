import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog, createEngine, type Engine } from "@miravo/core";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

let root: string;
let engine: Engine;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "miravo-scoped-ids-"));
  const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
  engine = createEngine({ factoryName: "scoped", seed: 42, persistence: { enabled: false } });
  engine.setTemplateLoader(
    createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const load = (templatePath: string) => engine.execute({ type: "loadTemplate", templatePath });

async function customPlant(site: string): Promise<string> {
  const path = join(root, "my-plant.miravo.yaml");
  await Bun.write(
    path,
    `kind: MiravoTemplate
version: "1"
name: my-plant
namespace: { enterprise: MiravoWorks, site: ${site} }
areas:
  - name: production
    lines:
      - name: machining
        assets:
          - { model: cnc-spindle, id: cnc-001 }
`,
  );
  return path;
}

test("two built-ins that both write chiller-001 load and run side by side", async () => {
  expect((await load("smart-factory")).success).toBe(true);
  expect((await load("pharma-cleanroom")).success).toBe(true);

  const factory = engine.runtime.getAsset("smart-factory-chiller-001");
  const cleanroom = engine.runtime.getAsset("pharma-cleanroom-chiller-001");
  expect(factory?.browsePath.at(-1)).toBe("chiller-001");
  expect(cleanroom?.browsePath.at(-1)).toBe("chiller-001");
  expect(factory?.browsePath.join("/")).not.toBe(cleanroom?.browsePath.join("/"));
  expect(engine.runtime.lines.stationIds()).toContain("smart-factory-cnc-001");
  for (let i = 0; i < 10; i++) engine.scheduler.tick();
  expect(
    engine.runtime.getAsset("smart-factory-cnc-001")?.members.get("scheduled_time_s")?.value,
  ).toBe(10);
});

test("a custom plant reusing cnc-001 loads beside Smart Factory on its own path", async () => {
  expect((await load("smart-factory")).success).toBe(true);
  expect((await load(await customPlant("detroit"))).success).toBe(true);
  expect(engine.runtime.getAsset("my-plant-cnc-001")?.browsePath.join("/")).toBe(
    "MiravoWorks/detroit/production/machining/cnc-001",
  );
});

test("a short id works while unique and lists the full ids once ambiguous", async () => {
  await load("smart-factory");
  const unique = await engine.execute({
    type: "setMember",
    assetId: "chiller-001",
    member: "run_command",
    value: true,
  });
  expect(unique.message).toContain('asset "smart-factory-chiller-001"');

  await load("pharma-cleanroom");
  const ambiguous = await engine.execute({
    type: "setMember",
    assetId: "chiller-001",
    member: "run_command",
    value: true,
  });
  expect(ambiguous.success).toBe(false);
  expect(ambiguous.message).toBe(
    'Asset "chiller-001" is in more than one loaded template: smart-factory-chiller-001, pharma-cleanroom-chiller-001.',
  );
  expect(engine.getAssetDetail("chiller-001")).toBeUndefined();
  expect(engine.getAssetDetail("pharma-cleanroom-chiller-001")?.id).toBe(
    "pharma-cleanroom-chiller-001",
  );
});

test("a plant on the same UNS path as a loaded asset fails, naming the path and its owner", async () => {
  await load("smart-factory");
  const clash = await load(await customPlant("smart-factory"));
  expect(clash.success).toBe(false);
  expect(clash.error).toContain(
    'path "MiravoWorks/smart-factory/production/machining/cnc-001" (template "smart-factory")',
  );
  expect(engine.runtime.hasAsset("my-plant-cnc-001")).toBe(false);
});
