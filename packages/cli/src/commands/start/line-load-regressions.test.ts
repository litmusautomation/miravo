import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { AssetModelSchema } from "@miravo/shared";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

test("failed production loads preflight collisions and incompatible members without reserving ids", async () => {
  const root = await mkdtemp(join(tmpdir(), "miravo-line-preflight-"));
  try {
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    const loader = createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog));
    const e = createEngine({ factoryName: "preflight", seed: 42, persistence: { enabled: false } });
    e.setTemplateLoader(loader);
    const load = (templatePath: string) => e.execute({ type: "loadTemplate", templatePath });
    e.runtime.registerModel(
      AssetModelSchema.parse({
        schema_version: "2",
        model: { name: "existing" },
        members: {
          temperature: { kind: "variable", data_type: "Double", access: "read", default: 20 },
        },
      }),
    );
    e.runtime.spawn("existing", 1, { assetName: "smart-factory-cnc-001" });
    const before = [...e.runtime.getModels().keys()];
    const collision = await load("smart-factory");
    expect(collision.success).toBe(false);
    expect(collision.error).toContain('id "smart-factory-cnc-001" (a standalone asset)');
    expect(e.runtime.lines.stationIds()).toEqual([]);
    expect([...e.runtime.getModels().keys()]).toEqual(before);
    expect(e.runtime.getAssetCount()).toBe(1);
    for (let i = 0; i < 10; i++) e.scheduler.tick();
    expect(e.runtime.getAsset("smart-factory-cnc-001")?.members.has("good_count")).toBe(false);
    e.runtime.remove("smart-factory-cnc-001");
    const run = await load("smart-factory");
    expect(run.success).toBe(true);
    expect((run.data as { assetIds: string[] }).assetIds).toContain("smart-factory-cnc-001");
    for (let i = 0; i < 10; i++) e.scheduler.tick();
    expect(
      e.runtime.getAsset("smart-factory-cnc-001")?.members.get("scheduled_time_s")?.value,
    ).toBe(10);

    const path = join(root, "bad.miravo.yaml");
    await Bun.write(
      path,
      JSON.stringify({
        kind: "MiravoTemplate",
        version: "1",
        name: "bad",
        areas: [
          {
            name: "area",
            lines: [
              {
                name: "bad",
                assets: [{ model: "bad", id: "bad-station" }],
                flow: {
                  source: "unlimited",
                  stations: [{ asset: "bad-station", ideal_cycle_s: 10, cycle_cv: 0 }],
                },
              },
            ],
          },
        ],
      }),
    );
    await Bun.write(
      join(root, "bad.asset.yaml"),
      JSON.stringify({
        schema_version: "2",
        model: { name: "bad" },
        members: {
          state_label: { kind: "variable", data_type: "String", access: "read", default: "ready" },
        },
      }),
    );
    const ids = [...e.runtime.lines.stationIds()];
    const rejected = await load(path);
    expect(rejected.success).toBe(false);
    expect(rejected.error).toContain("Station model already declares 'state_label'.");
    expect(e.runtime.lines.stationIds()).toEqual(ids);
    expect(e.runtime.getModel("bad")).toBeUndefined();
    expect(e.runtime.hasAsset("bad-station")).toBe(false);
    for (let i = 0; i < 10; i++) e.scheduler.tick();
    expect(
      e.runtime.getAsset("smart-factory-cnc-001")?.members.get("scheduled_time_s")?.value,
    ).toBeCloseTo(20, 6);

    await Bun.write(
      join(root, "bad.asset.yaml"),
      JSON.stringify({
        schema_version: "2",
        model: { name: "bad" },
        members: {
          temperature: { kind: "variable", data_type: "Double", access: "read", default: 20 },
        },
      }),
    );
    expect((await load(path)).success).toBe(true);
    const unchanged = e.runtime.getAsset("bad-station")?.members.get("run_id")?.value;
    const oldRun = e.runtime.getAsset("smart-factory-cnc-001")?.members.get("run_id")?.value;
    const removed = await e.execute({ type: "unloadTemplate", templateId: "smart-factory" });
    expect(removed.success).toBe(true);
    expect(e.runtime.lines.stationIds()).toEqual(["bad-station"]);
    expect(e.runtime.getAssetCount()).toBe(1);
    expect((await load("smart-factory")).success).toBe(true);
    expect(e.runtime.getAsset("smart-factory-cnc-001")?.members.get("run_id")?.value).not.toBe(
      oldRun,
    );
    expect(e.runtime.getAsset("smart-factory-cnc-001")?.members.get("good_count")?.value).toBe(0);
    expect(e.runtime.getAsset("bad-station")?.members.get("run_id")?.value).toBe(unchanged);
    for (let i = 0; i < 10; i++) e.scheduler.tick();
    expect(
      e.runtime.getAsset("smart-factory-cnc-001")?.members.get("scheduled_time_s")?.value,
    ).toBe(10);
    expect(e.runtime.getAsset("bad-station")?.members.get("good_count")?.value).toBe(1);
    expect(e.runtime.getAsset("bad-station")?.members.get("run_id")?.value).toBe(unchanged);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("late spawn failures roll back line registration, assets, models and generated naming", async () => {
  const root = await mkdtemp(join(tmpdir(), "miravo-line-rollback-"));
  try {
    const e = createEngine({ factoryName: "rollback", seed: 42, persistence: { enabled: false } });
    e.setTemplateLoader(createRuntimeTemplateLoader(new Map()));
    const load = (templatePath: string) => e.execute({ type: "loadTemplate", templatePath });
    e.runtime.registerModel(
      AssetModelSchema.parse({
        schema_version: "2",
        model: { name: "existing" },
        members: {
          temperature: { kind: "variable", data_type: "Double", access: "read", default: 20 },
        },
      }),
    );
    e.runtime.spawn("existing", 1, { assetName: "rollback-machine-002" });
    const path = join(root, "rollback.miravo.yaml");
    await Bun.write(
      join(root, "machine.asset.yaml"),
      JSON.stringify({
        schema_version: "2",
        model: { name: "machine" },
        parameters: { speed: { type: "float", default: 10 } },
        members: {
          temperature: { kind: "variable", data_type: "Double", access: "read", default: 20 },
        },
      }),
    );
    const config = {
      kind: "MiravoTemplate",
      version: "1",
      name: "rollback",
      areas: [
        {
          name: "area",
          lines: [
            {
              name: "line",
              assets: [
                { model: "machine", count: 2 },
                { model: "machine", id: "station" },
              ],
              flow: { source: "unlimited", stations: [{ asset: "station", ideal_cycle_s: 10 }] },
            },
          ],
        },
      ],
    };
    await Bun.write(path, JSON.stringify(config));
    const collision = await load(path);
    expect(collision.success).toBe(false);
    expect(collision.error).toContain('Asset ID "rollback-machine-002" already exists.');
    expect(e.runtime.getAssetCount()).toBe(1);
    expect([...e.runtime.getModels().keys()]).toEqual(["existing"]);
    expect(e.runtime.lines.stationIds()).toEqual([]);
    e.runtime.remove("rollback-machine-002");
    const run = await load(path);
    expect((run.data as { assetIds: string[] }).assetIds).toEqual([
      "rollback-machine-001",
      "rollback-machine-002",
      "rollback-station",
    ]);
    for (let i = 0; i < 10; i++) e.scheduler.tick();
    expect(e.runtime.getAsset("rollback-station")?.members.get("scheduled_time_s")?.value).toBe(10);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
