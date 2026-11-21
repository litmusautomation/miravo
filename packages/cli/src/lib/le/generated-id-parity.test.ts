import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { createRuntimeTemplateLoader } from "../../commands/start/template-loader.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

const templateId = "parity";

test("static LE ids match runtime for a bundle identified by its file stem", async () => {
  const root = await mkdtemp(join(tmpdir(), "miravo-le-id-parity-"));
  try {
    const templatePath = join(root, "parity.miravo.yaml");
    await Bun.write(
      join(root, "conveyor.asset.yaml"),
      JSON.stringify({
        schema_version: "2",
        model: { name: "conveyor" },
        members: {
          speed: { kind: "variable", data_type: "Double", access: "read", default: 10 },
        },
      }),
    );
    const body = JSON.stringify({
      kind: "MiravoTemplate",
      version: "1",
      name: "Parity Plant",
      protocols: { modbus: {} },
      areas: [
        {
          name: "area",
          lines: [
            {
              name: "line",
              assets: [
                { model: "conveyor", id: "station" },
                { model: "conveyor", count: 2 },
              ],
              flow: {
                source: "unlimited",
                stations: [{ asset: "station", ideal_cycle_s: 10, cycle_cv: 0 }],
              },
            },
          ],
        },
      ],
    });
    await Bun.write(templatePath, body);
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    const plan = await buildDesiredStateFromTemplate({
      templatePath,
      catalog,
      sourceHostname: "localhost",
      protocol: "modbus",
    });
    const e = createEngine({ factoryName: "parity", seed: 42, persistence: { enabled: false } });
    e.setTemplateLoader(createRuntimeTemplateLoader(new Map()));

    const loaded = await e.execute({ type: "loadTemplate", templatePath });

    expect(loaded.success).toBe(true);
    const assetIds = [
      `${templateId}-station`,
      `${templateId}-conveyor-001`,
      `${templateId}-conveyor-002`,
    ];
    expect(e.getLoadedTemplates()[0]?.templateId).toBe(templateId);
    expect(e.getLoadedTemplates()[0]?.assetIds).toEqual(assetIds);
    expect(plan.desired.devices.map((device) => device.assetId)).toEqual(assetIds);
    for (let i = 0; i < 20; i++) e.scheduler.tick();
    expect(e.runtime.getAsset(`${templateId}-station`)?.members.get("good_count")?.value).toBe(2);
    expect(e.runtime.getAsset(`${templateId}-conveyor-001`)?.members.get("speed")?.value).toBe(10);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("static LE returns the runtime template id for a namespaced catalog id", async () => {
  const root = await mkdtemp(join(tmpdir(), "miravo-le-id-canonical-"));
  try {
    await Bun.write(
      join(root, "conveyor.asset.yaml"),
      JSON.stringify({
        schema_version: "2",
        model: { name: "conveyor" },
        members: { speed: { kind: "variable", data_type: "Double", access: "read", default: 1 } },
      }),
    );
    const body = JSON.stringify({
      kind: "MiravoTemplate",
      version: "1",
      name: "Namespaced Plant",
      protocols: { modbus: {} },
      areas: [{ name: "area", lines: [{ name: "line", assets: [{ model: "conveyor" }] }] }],
    });
    const entryPath = join(root, "entry.miravo.yaml");
    await Bun.write(entryPath, body);
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    const base = { catalog, sourceHostname: "localhost", protocol: "modbus" } as const;

    const namespaced = await buildDesiredStateFromTemplate({
      ...base,
      templatePath: entryPath,
      templateId: "acme/line-a",
    });

    expect(namespaced.templateId).toBe("acme-line-a");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
