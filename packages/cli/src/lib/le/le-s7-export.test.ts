import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { createTmpFileUtils } from "@miravo/core/test-tmp-utils";
import { S7MappingStore } from "../../../../protocols/s7/src/mapping.ts";
import { createRuntimeTemplateLoader } from "../../commands/start/template-loader.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";
import { buildLeExport } from "./le-template-exporter.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-le-s7-export"),
);

afterEach(async () => {
  await cleanupTmpDir();
});

const MIXER_MODEL = `schema_version: "2"
model:
  name: mixer
members:
  speed:
    kind: variable
    data_type: Double
    access: read
  running:
    kind: variable
    data_type: Boolean
    access: readwrite
  batches:
    kind: variable
    data_type: UInt32
    access: read
  recipe:
    kind: property
    data_type: String
    access: read
    default: "R-1"
`;

async function planS7Template(
  liveManifest?: Parameters<typeof buildDesiredStateFromTemplate>[0]["liveManifest"],
) {
  const templatePath = await writeTmpFile(
    "s7-plant.miravo.yaml",
    `kind: MiravoTemplate
version: "1"
name: s7-plant
protocols:
  s7: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: mixer
            count: 2
`,
  );
  await writeTmpFile("mixer.asset.yaml", MIXER_MODEL);
  const result = await buildDesiredStateFromTemplate({
    templatePath,
    catalog: new ContentCatalog({ cwd: tmpDir, miravoHome: resolve(tmpDir, ".miravo-home") }),
    sourceHostname: "miravo",
    liveManifest,
  });
  return { templatePath, result };
}

function settings(tag: { properties: readonly { Key: string; Value: string }[] }) {
  return Object.fromEntries(tag.properties.map((p) => [p.Key, p.Value]));
}

describe("Litmus Edge S7 export", () => {
  test("plans DB tags at the addresses a fresh runtime ledger assigns", async () => {
    const { templatePath, result } = await planS7Template();

    const device = result.desired.devices.find((d) => d.assetId === "s7-plant-mixer-002");
    expect(device?.properties).toEqual([
      { Key: "networkAddress", Value: "miravo" },
      { Key: "networkPort", Value: "1102" },
      { Key: "slotNumber", Value: "1" },
    ]);
    expect(
      device?.tags.map((tag) => [tag.tagName, tag.name, tag.valueType, settings(tag)]),
    ).toEqual([
      ["speed", "DB", "lreal", { DB: "2", address: "262", count: "1", pollingInterval: "1000" }],
      [
        "running",
        "DB(bit)",
        "bool",
        { DB: "2", address: "2600", count: "1", pollingInterval: "1000" },
      ],
      ["batches", "DB", "udint", { DB: "2", address: "0", count: "1", pollingInterval: "1000" }],
      ["recipe", "DB", "string", { DB: "2", address: "4", count: "1", pollingInterval: "1000" }],
    ]);

    const engine = createEngine({ factoryName: "s7-plant", seed: 42 });
    engine.setTemplateLoader(createRuntimeTemplateLoader(new Map()));
    expect((await engine.execute({ type: "loadTemplate", templatePath })).success).toBe(true);
    const store = new S7MappingStore(resolve(tmpDir, "ledger.sqlite"));
    try {
      const blocks = store.allocate(engine.graph.snapshot());
      expect(blocks).toHaveLength(2);
      for (const block of blocks) {
        const planned = result.desired.devices.find((d) => d.assetId === block.assetId);
        for (const member of block.members) {
          const tag = planned?.tags.find((t) => t.tagName === member.memberName);
          const bit = member.dataType === "Boolean";
          expect(tag && settings(tag)).toMatchObject({
            DB: String(block.dbNumber),
            address: String(bit ? member.byteOffset * 10 : member.byteOffset),
          });
        }
      }
    } finally {
      store.close();
      await engine.stop();
    }
  });

  test("prefers the running ledger's DB and offsets over the fresh layout", async () => {
    const { result } = await planS7Template({
      template: "s7-plant",
      generatedAt: new Date().toISOString(),
      protocols: { s7: { enabled: true, port: 1102 } },
      tags: [
        {
          asset: "s7-plant-mixer-001",
          browsePath: "runtime/line/s7-plant-mixer-001",
          member: "running",
          model: "mixer",
          dataType: "Boolean",
          access: "readwrite",
          kind: "variable",
          protocols: { s7: { dbNumber: 7, byteOffset: 12, address: "DB7,X12.0" } },
        },
      ],
      summary: { totalTags: 1, totalAssets: 1, enabledProtocols: ["s7"] },
    });

    const device = result.desired.devices.find((d) => d.assetId === "s7-plant-mixer-001");
    expect(device?.tags.map((tag) => [tag.tagName, tag.name, settings(tag)])).toEqual([
      ["running", "DB(bit)", { DB: "7", address: "120", count: "1", pollingInterval: "1000" }],
    ]);
  });

  test("writes the Siemens S7 driver, DB settings and a DB column into the LE files", async () => {
    const { result } = await planS7Template();
    const { templateJson, tagsCSV } = buildLeExport(result.desired, "s7-plant", "instance-a");

    const template = JSON.parse(templateJson) as {
      devicehub: {
        Devs: {
          Dev: { driverId: string; settings: Record<string, string> };
          Registers: { tag_name: string; value_type: string; settings: Record<string, string> }[];
        }[];
      };
    };
    const [first] = template.devicehub.Devs;
    expect(first?.Dev.driverId).toBe("01E8B6CE-1D26-4215-8E4A-B5807F389E71");
    expect(first?.Dev.settings).toEqual({
      networkAddress: "miravo",
      networkPort: "1102",
      slotNumber: "1",
    });
    expect(first?.Registers.find((r) => r.tag_name === "speed")).toMatchObject({
      value_type: "lreal",
      settings: { DB: "1", address: "262", count: "1", pollingInterval: "1000" },
    });

    const [header, ...rows] = tagsCSV.trim().split("\n");
    const columns = header?.split(",") ?? [];
    const running = rows.find((row) => row.includes(",running,"))?.split(",") ?? [];
    expect(columns.slice(-5)).toEqual(["DB", "address", "count", "pollingInterval", "endianness"]);
    expect(running.slice(2, 7)).toEqual(["Siemens S7", "DB(bit)", "running", "", "bool"]);
    // LE reads CSV polling intervals in seconds.
    expect(running.slice(-5)).toEqual(["1", "2600", "1", "1.0000000000", ""]);
  });
});
