import { expect, spyOn, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildManifest, ContentCatalog, createEngine } from "@miravo/core";
import { planS7Layout } from "@miravo/s7";
import { S7Adapter } from "../../../../protocols/s7/src/adapter.ts";
import { encode } from "../../../../protocols/s7/src/encoding.ts";
import { type S7DataBlock, S7MappingStore } from "../../../../protocols/s7/src/mapping.ts";
import { NativeS7Server } from "../../../../protocols/s7/src/native.ts";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../commands/start/template-loader.ts";
import { buildDesiredStateFromModel } from "../admin-handlers/integrations/apply-model.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

test("Detroit keeps full genealogy through packing without publishing it as an S7 STRING", async () => {
  const root = await mkdtemp(join(tmpdir(), "detroit-s7-"));
  const site = "acme-detroit";
  const press = `${site}-press-op40`;
  const engine = createEngine({
    factoryName: site,
    seed: 20261015,
    tickIntervalMs: 1000,
    persistence: { enabled: false },
  });
  const store = new S7MappingStore(join(root, "mapping.sqlite"));
  try {
    const bundle = join(root, site);
    await cp(
      resolve(import.meta.dir, "../../../../../examples/miravo-litmus-edge-dfd/miravo", site),
      bundle,
      { recursive: true },
    );
    const templatePath = join(bundle, `${site}.miravo.yaml`);
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    expect((await engine.execute({ type: "loadTemplate", templatePath })).success).toBe(true);
    const snapshot = engine.graph.snapshot();
    const blocks = store.allocate(snapshot);
    const block = blocks.find((b) => b.assetId === press);
    if (!block) throw new Error("Missing Detroit S7 press");
    const server = spyOn(NativeS7Server.prototype, "start").mockImplementation(() => {});
    const adapter = new S7Adapter(engine.bus, engine, { stateDirectory: root });
    try {
      await adapter.start({ name: "s7", enabled: true, port: 0, mappingId: "range" });
      const io = server.mock.calls[0]?.[1];
      if (!io || !block.reserved) throw new Error("Missing reserved S7 span");
      const { offset, length } = block.reserved;
      const bytes = io.read(block.dbNumber, offset - 2, length + 4);
      expect(bytes?.length).toBe(length + 4);
      expect(bytes?.slice(2, -2)).toEqual(Buffer.alloc(length));
      expect(io.write(block.dbNumber, offset, Buffer.alloc(length))).toBe(false);
      expect(io.write(block.dbNumber, offset - 2, Buffer.alloc(length + 4))).toBe(false);
    } finally {
      server.mockRestore();
      await adapter.stop();
    }
    const read = (asset: string, name: string) =>
      engine.graph.getNode(asset)?.members.get(name)?.value;
    const packed = () => read(`${site}-robot-pack`, "good_count");
    for (let second = 0; second < 600 && !packed(); second++) {
      engine.scheduler.tick();
      for (const member of block.members) {
        const value = read(press, member.memberName);
        if (value !== undefined) encode(member.dataType, value);
      }
    }
    expect(packed()).toBeGreaterThan(0);
    expect(String(read(press, "last_serial_history")).length).toBeGreaterThan(254);
    expect(JSON.parse(String(read(`${site}-robot-pack`, "last_serial_history")))).toHaveLength(6);
    expect(block.members.some((m) => m.memberName === "last_serial_history")).toBe(false);
    expect(block.members.find((m) => m.memberName === "last_serial_id")?.address).toBe(
      "DB2,STRING1110.254",
    );
    const { desired } = await buildDesiredStateFromTemplate({
      templatePath,
      catalog,
      sourceHostname: "localhost",
    });
    const device = desired.devices.find((d) => d.assetId === press);
    const tags = device?.tags;
    const model = desired.models.find((m) => m.name === device?.modelName.toUpperCase());
    expect(model?.leDtJson).toMatchObject([
      {
        dynamicAttributes: expect.arrayContaining([
          expect.objectContaining({ name: "last_serial_id" }),
        ]),
      },
    ]);
    expect(JSON.stringify(model?.leDtJson)).not.toContain("last_serial_history");
    expect(tags?.map((t) => t.tagName).sort()).toEqual(
      block.members.map((m) => m.memberName).sort(),
    );
    expect(tags?.find((t) => t.tagName === "last_serial_id")?.properties).toContainEqual({
      Key: "address",
      Value: "1110",
    });
    const node = snapshot.assets.get(press);
    if (!node) throw new Error("Missing press graph node");
    const cloned = structuredClone(node.memberDefs);
    const layout = planS7Layout([{ assetId: press, members: cloned }]);
    expect(layout.map((m) => m.memberName)).toEqual(block.members.map((m) => m.memberName));
    const text = {
      kind: "variable",
      dataType: "String",
      access: "read",
      unit: undefined,
      euRange: undefined,
    } as const;
    const force = node.memberDefs.get("press_force");
    if (!force) throw new Error("Missing press force");
    const customDefs = new Map([
      ["press_force", force],
      ["last_serial_history", text],
      ["last_serial_id", text],
    ]);
    const legacy = new S7MappingStore(join(root, "legacy.sqlite"));
    try {
      const custom = legacy.allocate({
        assets: new Map([[press, { ...node, memberDefs: customDefs }]]),
      });
      const history = custom[0]?.members.find((m) => m.memberName === "last_serial_history");
      if (!history) throw new Error("Custom history needs a real S7 register");
      expect(history.address).toBe("DB1,STRING0.254");
      expect(() => encode(history.dataType, "x".repeat(255))).toThrow("at most 254");
      expect(
        planS7Layout([{ assetId: press, members: customDefs }]).map((m) => m.memberName),
      ).toEqual(["last_serial_history", "last_serial_id", "press_force"]);
      const manifest = (dataBlocks: S7DataBlock[]) =>
        buildManifest({
          graph: { assets: new Map([[press, node]]) },
          availableAdapters: [{ name: "s7", enabled: true, config: { port: 1102 } }],
          adapterIntrospection: new Map([["s7", { dataBlocks }]]),
        });
      const liveTemplate = await buildDesiredStateFromTemplate({
        templatePath,
        catalog,
        sourceHostname: "localhost",
        liveManifest: manifest(custom),
      });
      const liveTags = liveTemplate.desired.devices.find((d) => d.assetId === press)?.tags;
      expect(liveTags?.map((t) => t.tagName).sort()).toEqual(["last_serial_id", "press_force"]);
      expect(liveTags?.find((t) => t.tagName === "press_force")?.properties).toContainEqual({
        Key: "address",
        Value: "512",
      });
      const upgradedBlocks = legacy.allocate(snapshot);
      const upgraded = upgradedBlocks.find((b) => b.assetId === press);
      expect(upgraded?.members.some((m) => m.memberName === "last_serial_history")).toBe(false);
      expect(upgraded?.members.find((m) => m.memberName === "last_serial_id")?.address).toBe(
        "DB1,STRING256.254",
      );
      const modelApply = await buildDesiredStateFromModel({
        catalog,
        modelName: node.assetType,
        deviceName: press,
        sourceHostname: "localhost",
        protocol: "s7",
        liveManifest: manifest(upgradedBlocks),
      });
      const modelTags = modelApply.desired.devices[0]?.tags;
      const forceTag = modelTags?.find((t) => t.tagName === "press_force");
      expect(forceTag?.properties).toContainEqual({ Key: "DB", Value: "1" });
      expect(forceTag?.properties).toContainEqual({ Key: "address", Value: "512" });
      expect(modelTags?.some((t) => t.tagName === "last_serial_history")).toBe(false);
    } finally {
      legacy.close();
    }
  } finally {
    store.close();
    await engine.stop();
    await rm(root, { recursive: true, force: true });
  }
});
