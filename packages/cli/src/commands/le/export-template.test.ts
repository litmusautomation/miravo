import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { createTmpFileUtils } from "@miravo/core/test-tmp-utils";
import { exportLeTemplateFiles } from "./export-template.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-export-le-template"),
);

afterEach(cleanupTmpDir);

const TANK_MODEL = `schema_version: "2"
model:
  name: tank
members:
  level:
    kind: variable
    data_type: Float
    access: read
`;

async function mixedScopeTemplate(): Promise<string> {
  await writeTmpFile("tank.asset.yaml", TANK_MODEL);
  return writeTmpFile(
    "mixed.miravo.yaml",
    `kind: MiravoTemplate
version: "1"
name: mixed
protocols:
  mqtt: {}
  modbus: {}
  opcua: {}
  s7: {}
areas:
  - name: area_a
    protocol_scope: [mqtt]
    lines:
      - name: line_a
        assets:
          - model: tank
            count: 2
  - name: area_b
    protocol_scope: [modbus]
    lines:
      - name: line_b
        assets:
          - model: tank
            count: 1
  - name: area_c
    protocol_scope: [s7]
    lines:
      - name: line_c
        assets:
          - model: tank
            count: 1
`,
  );
}

async function run(extra: { protocol?: "mqtt" | "modbus"; output?: string; force?: boolean }) {
  const templatePath = await mixedScopeTemplate();
  return exportLeTemplateFiles({
    templatePath,
    templateRef: "mixed",
    templateId: "mixed",
    catalog: new ContentCatalog({ cwd: tmpDir, miravoHome: resolve(tmpDir, ".miravo-home") }),
    host: "10.0.0.5",
    exposedPorts: {},
    rawExposedPorts: [],
    ...extra,
  });
}

const OUT = () => resolve(tmpDir, "out/mixed");

describe("exportLeTemplateFiles", () => {
  test("without --protocol writes one file set covering every asset and counts per protocol", async () => {
    const result = await run({ output: OUT() });

    expect(result.warning).toBeUndefined();
    expect(result.assetCount).toBe(4);
    expect([...result.protocolCounts]).toEqual([
      ["modbus", 1],
      ["mqtt", 2],
      ["s7", 1],
    ]);
    expect(result.jsonPath).toBe(`${OUT()}.le-template.json`);
    const json = JSON.parse(await Bun.file(result.jsonPath).text());
    expect(json.devicehub.Devs).toHaveLength(4);
    const csv = await Bun.file(result.csvPath).text();
    expect(csv).toContain("MQTT Client");
    expect(csv).toContain("Modbus TCP");
    expect(csv).toContain("Siemens S7");
  });

  test("with --protocol warns about skipped assets and suggests omitting --protocol", async () => {
    const result = await run({ protocol: "modbus", output: OUT() });

    expect(result.assetCount).toBe(1);
    expect(result.jsonPath).toBe(`${OUT()}.le-template.json`);
    expect(result.warning).toContain("3 asset(s) not exported: not scoped to modbus");
    expect(result.warning).toContain("omit --protocol to export every asset in one file");
    expect(result.warning).toContain("--protocol mqtt");
    expect(result.warning).toContain("--protocol s7");
  });

  test("default prefix is protocol-suffixed only with --protocol", async () => {
    await mixedScopeTemplate();
    const cwd = process.cwd();
    process.chdir(tmpDir);
    try {
      expect((await run({ protocol: "modbus" })).jsonPath).toBe("mixed-modbus.le-template.json");
      expect((await run({ protocol: "mqtt" })).jsonPath).toBe("mixed-mqtt.le-template.json");
      expect((await run({})).jsonPath).toBe("mixed.le-template.json");
    } finally {
      process.chdir(cwd);
    }
  });

  test("refuses to overwrite and writes nothing when any target exists", async () => {
    await writeTmpFile("out/mixed-tags.csv", "keep");

    await expect(run({ output: OUT() })).rejects.toThrow("Refusing to overwrite");
    expect(await Bun.file(`${OUT()}.le-template.json`).exists()).toBe(false);
  });

  test("--force overwrites the existing files", async () => {
    await writeTmpFile("out/mixed-tags.csv", "keep");

    const result = await run({ output: OUT(), force: true });

    expect(await Bun.file(result.csvPath).text()).toContain("MQTT Client");
    expect(await Bun.file(result.jsonPath).exists()).toBe(true);
  });
});
