import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { buildRegisterMap } from "@miravo/modbus";
import { planS7Layout } from "@miravo/s7";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../commands/start/template-loader.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

const TEMPLATE = "proveit-kestrel-pharma";
const TEMPLATE_FILE = resolve(
  import.meta.dir,
  "../../../../content/templates",
  TEMPLATE,
  `${TEMPLATE}.miravo.yaml`,
);
const root = await mkdtemp(join(tmpdir(), "le-flow-parity-"));
afterAll(() => rm(root, { recursive: true, force: true }));

function tagProperty(
  tags: readonly { tagName: string; properties: readonly { Key: string; Value: string }[] }[],
  member: string,
  key: string,
): string | undefined {
  return tags.find((t) => t.tagName === member)?.properties.find((p) => p.Key === key)?.Value;
}

/** Offline export must address every plant-flow station exactly where the running server serves it. */
describe("LE static plan of a plant-flow template", () => {
  test("only tracked stations export serial tags and a shared twin binds only common device tags", async () => {
    const templatePath = join(root, "trace.miravo.yaml");
    await Bun.write(
      join(root, "machine.asset.yaml"),
      `schema_version: "2"
model: { name: machine }
members:
  speed: { kind: variable, data_type: Double, access: read, default: 10 }
`,
    );
    await Bun.write(
      templatePath,
      `kind: MiravoTemplate
version: "1"
name: Trace
areas:
  - name: Workshop
    lines:
      - name: Production
        assets:
          - { model: machine, id: mark }
          - { model: machine, id: pack }
          - { model: machine, id: spare }
flows:
  - name: parts
    products: [{ code: A, id: 1, name: Alpha, lot_prefix: AL }]
    schedule: [{ product: A, lots: 1 }]
    serials: { pieces_per_lot: 2 }
    stages:
      - { id: marking, mode: batch, stations: [mark], cycle_s: 5, unit: piece }
      - { id: packing, mode: batch, stations: [pack], cycle_s: 5, unit: piece, from: [marking], buffer: { capacity: 2 } }
`,
    );
    const { desired } = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: new ContentCatalog({ cwd: root, miravoHome: join(root, "home") }),
      sourceHostname: "localhost",
      protocol: "opcua",
    });
    const engine = createEngine({ factoryName: "trace", persistence: { enabled: false } });
    engine.setTemplateLoader(createRuntimeTemplateLoader(new Map()));
    try {
      expect((await engine.execute({ type: "loadTemplate", templatePath })).success).toBe(true);
      const members = engine.graph.snapshot().assets.get("trace-pack")?.memberDefs;
      const serials = [...(members ?? [])].filter(([name]) => name.includes("serial"));
      expect(serials).toHaveLength(9);
      const tags = (id: string) => desired.devices.find((device) => device.assetId === id)?.tags;
      for (const id of ["trace-mark", "trace-pack"]) {
        expect(tags(id)).toEqual(
          expect.arrayContaining(
            serials.map(([tagName, def]) =>
              expect.objectContaining({ tagName, valueType: def.dataType.toLowerCase() }),
            ),
          ),
        );
      }
      expect(tags("trace-spare")?.some((tag) => tag.tagName.includes("serial"))).toBe(false);
      expect(desired.models[0]?.leDtJson).toMatchObject([
        { dynamicAttributes: [expect.objectContaining({ name: "speed" })] },
      ]);
      const subset = await buildDesiredStateFromTemplate({
        templatePath,
        catalog: new ContentCatalog({ cwd: root, miravoHome: join(root, "home") }),
        sourceHostname: "localhost",
        protocol: "opcua",
        filters: { assetIds: new Set(["trace-mark", "trace-pack"]) },
      });
      expect(subset.desired.models[0]?.leDtJson).toMatchObject([
        { dynamicAttributes: [expect.objectContaining({ name: "speed" })] },
      ]);
      const stationsOnly = (await Bun.file(templatePath).text()).replace(
        "          - { model: machine, id: spare }\n",
        "",
      );
      await Bun.write(templatePath, stationsOnly);
      const tracked = await buildDesiredStateFromTemplate({
        templatePath,
        catalog: new ContentCatalog({ cwd: root, miravoHome: join(root, "home") }),
        sourceHostname: "localhost",
        protocol: "opcua",
      });
      expect(tracked.desired.models[0]?.leDtJson).toMatchObject([
        {
          dynamicAttributes: expect.arrayContaining(
            serials.map(([name]) =>
              expect.objectContaining({
                name,
                topicExpression: `devicehub.alias.{device}.${name}`,
              }),
            ),
          ),
        },
      ]);
      const mixed = (await Bun.file(templatePath).text())
        .replace("id: mark }", "id: mark, protocol_scope: [opcua] }")
        .replace("id: pack }", "id: pack, protocol_scope: [s7] }");
      await Bun.write(templatePath, mixed);
      for (const ids of [["trace-mark", "trace-pack"], ["trace-pack"]]) {
        const { desired: plan } = await buildDesiredStateFromTemplate({
          templatePath,
          catalog: new ContentCatalog({ cwd: root, miravoHome: join(root, "home") }),
          sourceHostname: "localhost",
          filters: { assetIds: new Set(ids) },
        });
        expect(plan.devices.map((d) => d.protocol)).toEqual(
          ids.length === 2 ? ["opcua", "s7"] : ["s7"],
        );
        expect(JSON.stringify(plan.models[0]?.leDtJson)).not.toContain("last_serial_history");
        expect(plan.models[0]?.leDtJson).toMatchObject([
          {
            dynamicAttributes: expect.arrayContaining([
              expect.objectContaining({ name: "last_serial_id" }),
            ]),
          },
        ]);
      }
    } finally {
      await engine.stop();
    }
  });

  test.each([
    "smart-factory",
    "water-treatment",
    "commercial-building",
    "backup-power",
    "district-heating",
    "pharma-cleanroom",
  ])(
    "%s exports every numeric member at its live Modbus address without overlaps",
    async (site) => {
      const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
      const templatePath = resolve(
        import.meta.dir,
        "../../../../content/templates",
        site,
        `${site}.miravo.yaml`,
      );
      const plan = async (protocol: "modbus" | "opcua") =>
        (
          await buildDesiredStateFromTemplate({
            templatePath,
            catalog,
            sourceHostname: "localhost",
            protocol,
          })
        ).desired.devices;
      const engine = createEngine({ factoryName: site, persistence: { enabled: false } });
      try {
        engine.setTemplateLoader(
          createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
        );
        expect((await engine.execute({ type: "loadTemplate", templatePath: site })).success).toBe(
          true,
        );
        const live = buildRegisterMap(engine.graph.snapshot());
        expect(live.truncated).toBe(false);
        expect(live.entries.length).toBeGreaterThan(0);
        const devices = await plan("modbus");
        const tags = new Map(
          devices.flatMap((d) => d.tags.map((t) => [`${d.assetId}/${t.tagName}`, t] as const)),
        );
        expect(tags.size).toBe(live.entries.length);
        let end = 0;
        for (const entry of live.entries) {
          const tag = tags.get(`${entry.assetId}/${entry.memberName}`);
          expect(tag?.properties.find((p) => p.Key === "address")?.Value).toBe(
            String(entry.registerAddress),
          );
          expect(entry.registerAddress).toBeGreaterThanOrEqual(end);
          end = entry.registerAddress + entry.registerCount;
        }
        expect(end).toBeLessThanOrEqual(65536);
        if (site === "smart-factory") {
          const opc = await plan("opcua");
          const stations = devices.filter((d) => d.tags.some((t) => t.tagName === "serial_seq"));
          expect(stations).toHaveLength(6);
          for (const station of stations) {
            const ua = opc.find((d) => d.assetId === station.assetId);
            for (const prefix of ["", "last_"]) {
              expect(tags.get(`${station.assetId}/${prefix}serial_seq`)?.valueType).toBe("uint32");
              expect(tags.has(`${station.assetId}/${prefix}serial_id`)).toBe(false);
              expect(ua?.tags.find((t) => t.tagName === `${prefix}serial_id`)?.valueType).toBe(
                "string",
              );
            }
          }
        }
      } finally {
        await engine.stop();
      }
    },
  );

  test("Modbus registers and S7 offsets equal the live server's, with the lot members exported", async () => {
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    const plan = (protocol: "modbus" | "s7") =>
      buildDesiredStateFromTemplate({
        templatePath: TEMPLATE_FILE,
        catalog,
        sourceHostname: "source.example.local",
        protocol,
      });
    const modbusPlan = (await plan("modbus")).desired.devices;
    const s7Plan = (await plan("s7")).desired.devices;
    const engine = createEngine({
      factoryName: "le-flow-parity",
      seed: 7,
      persistence: { enabled: false },
    });
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    expect((await engine.execute({ type: "loadTemplate", templatePath: TEMPLATE })).success).toBe(
      true,
    );
    const graph = engine.graph.snapshot();

    const modbus = buildRegisterMap(graph).entries;
    expect(modbus.length).toBeGreaterThan(200);
    const flowDevice = modbusPlan.find((d) => d.assetId.endsWith("curing-room-b-01"));
    expect(flowDevice?.tags.map((t) => t.tagName)).toEqual(
      expect.arrayContaining(["lot_seq", "good_count", "oldest_lot_age_h", "next_release_h"]),
    );
    expect(flowDevice?.tags.some((tag) => tag.tagName === "serial_seq")).toBe(false);
    for (const entry of modbus) {
      const device = modbusPlan.find((d) => d.assetId === entry.assetId);
      expect(tagProperty(device?.tags ?? [], entry.memberName, "address")).toBe(
        String(entry.registerAddress),
      );
    }

    const s7Nodes = [...graph.assets].filter(([id]) => s7Plan.some((d) => d.assetId === id));
    expect(s7Nodes.length).toBeGreaterThanOrEqual(5);
    const s7Layout = planS7Layout(
      s7Nodes.map(([assetId, node]) => ({ assetId, members: node.memberDefs })),
    );
    for (const member of s7Layout) {
      const device = s7Plan.find((d) => d.assetId === member.assetId);
      const tag = device?.tags.find((t) => t.tagName === member.memberName);
      if (!tag || member.dataType === "Boolean") continue;
      expect(tagProperty(device?.tags ?? [], member.memberName, "address")).toBe(
        String(member.byteOffset),
      );
    }
    await engine.stop();
  });
});
