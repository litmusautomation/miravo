import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { createTmpFileUtils } from "@miravo/core/test-tmp-utils";
import { MiravoError } from "@miravo/shared";
import { buildDesiredStateFromModel } from "../integrations/apply-model.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-apply-model"),
);

afterEach(async () => {
  await cleanupTmpDir();
});

function createCatalog(): ContentCatalog {
  return new ContentCatalog({
    cwd: tmpDir,
    miravoHome: resolve(tmpDir, ".miravo-home"),
  });
}

async function captureMiravoError(fn: () => Promise<unknown>): Promise<MiravoError | undefined> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof MiravoError) return error;
    throw error;
  }
  return undefined;
}

describe("buildDesiredStateFromModel", () => {
  test("builds scalar Modbus tags with runtime-compatible addresses", async () => {
    const modelPath = await writeTmpFile(
      "probe.asset.yaml",
      `schema_version: "2"
model:
  name: probe
members:
  z_temp:
    kind: variable
    data_type: Float
    access: read
  label:
    kind: property
    data_type: String
    access: read
    default: "probe"
  health_state: { kind: variable, data_type: String, access: read }
  active:
    kind: variable
    data_type: Boolean
    access: read
  count_total:
    kind: variable
    data_type: UInt32
    access: read
`,
    );

    const result = await buildDesiredStateFromModel({
      modelName: modelPath,
      catalog: createCatalog(),
      sourceHostname: "miravo.local",
      protocol: "modbus",
      deviceName: "probe-001",
    });

    const device = result.desired.devices[0];
    const asset = result.desired.assets[0];
    const twin = result.desired.models[0]?.leDtJson;
    expect(JSON.stringify(twin)).not.toContain("health_state");
    expect(twin).toMatchObject([
      {
        staticAttributes: expect.arrayContaining([expect.objectContaining({ key: "label" })]),
        dynamicAttributes: expect.arrayContaining([expect.objectContaining({ name: "active" })]),
      },
    ]);
    expect(device?.assetId).toBe("probe-001");
    expect(device?.deviceName).toBe("probe_001");
    expect(asset?.assetId).toBe("probe-001");
    expect(asset?.dtInstanceName).toBe("probe_001");
    expect(asset?.boundDeviceName).toBe("probe_001");
    expect(device?.properties).toContainEqual({ Key: "Zero-Based Addressing", Value: "1" });
    expect(device?.tags.map((tag) => tag.tagName)).toEqual(["active", "count_total", "z_temp"]);
    expect(device?.tags.map((tag) => tag.valueType)).toEqual(["word", "uint32", "float32"]);
    expect(
      device?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "address")?.Value,
      ),
    ).toEqual(["0", "1", "3"]);
    expect(
      device?.tags.map((tag) => tag.properties.find((property) => property.Key === "count")?.Value),
    ).toEqual(["1", "1", "1"]);
    expect(
      device?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "pollingInterval")?.Value,
      ),
    ).toEqual(["1000", "1000", "1000"]);
  });

  test("exposed port overrides the live endpoint port but not the reported port decision", async () => {
    const modelPath = await writeTmpFile(
      "probe.asset.yaml",
      `schema_version: "2"
model:
  name: probe
members:
  z_temp:
    kind: variable
    data_type: Float
    access: read
`,
    );

    const result = await buildDesiredStateFromModel({
      modelName: modelPath,
      catalog: createCatalog(),
      sourceHostname: "192.168.1.100",
      protocol: "modbus",
      deviceName: "probe-001",
      livePorts: { modbus: 11502 },
      exposedPorts: { modbus: 5520 },
    });

    const device = result.desired.devices[0];
    expect(device?.endpoint).toEqual({ host: "192.168.1.100", port: 5520 });
    expect(device?.properties).toContainEqual({ Key: "networkPort", Value: "5520" });
    expect(result.portDecisions[0]?.port).toBe(11502);
  });

  test("uses live manifest addresses with scalar Modbus counts", async () => {
    const modelPath = await writeTmpFile(
      "probe.asset.yaml",
      `schema_version: "2"
model:
  name: probe
members:
  z_temp:
    kind: variable
    data_type: Float
    access: read
  active:
    kind: variable
    data_type: Boolean
    access: read
`,
    );

    const result = await buildDesiredStateFromModel({
      modelName: modelPath,
      catalog: createCatalog(),
      sourceHostname: "miravo.local",
      protocol: "modbus",
      deviceName: "probe-001",
      liveManifest: {
        generatedAt: new Date().toISOString(),
        protocols: { modbus: { enabled: true, port: 1502 } },
        tags: [
          {
            asset: "probe-001",
            browsePath: "area/line/probe-001",
            member: "z_temp",
            model: "probe",
            dataType: "Float",
            access: "read",
            kind: "variable",
            protocols: {
              modbus: { address: 20, count: 2, registerType: "float32", access: "ro" },
            },
          },
          {
            asset: "probe-001",
            browsePath: "area/line/probe-001",
            member: "active",
            model: "probe",
            dataType: "Boolean",
            access: "read",
            kind: "variable",
            protocols: {
              modbus: { address: 22, count: 1, registerType: "boolean", access: "ro" },
            },
          },
        ],
        summary: { totalTags: 2, totalAssets: 1, enabledProtocols: ["modbus"] },
      },
    });

    const device = result.desired.devices[0];
    expect(device?.browsePath).toBe("area/line/probe-001");
    expect(device?.tags.map((tag) => tag.unsPath)).toEqual([
      "area/line/probe-001/z_temp",
      "area/line/probe-001/active",
    ]);
    expect(
      device?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "address")?.Value,
      ),
    ).toEqual(["20", "22"]);
    expect(
      device?.tags.map((tag) => tag.properties.find((property) => property.Key === "count")?.Value),
    ).toEqual(["1", "1"]);
  });

  test("rejects a running asset that is not exposed through the requested protocol", async () => {
    const modelPath = await writeTmpFile(
      "probe.asset.yaml",
      `schema_version: "2"
model:
  name: probe
members:
  z_temp:
    kind: variable
    data_type: Float
    access: read
`,
    );

    const error = await captureMiravoError(() =>
      buildDesiredStateFromModel({
        modelName: modelPath,
        catalog: createCatalog(),
        sourceHostname: "miravo.local",
        protocol: "modbus",
        deviceName: "probe-001",
        liveManifest: {
          generatedAt: new Date().toISOString(),
          protocols: { mqtt: { enabled: true, port: 1883 }, modbus: { enabled: true, port: 1502 } },
          tags: [
            {
              asset: "probe-001",
              browsePath: "area/line/probe-001",
              member: "z_temp",
              model: "probe",
              dataType: "Float",
              access: "read",
              kind: "variable",
              protocols: {
                mqtt: { topic: "area/line/probe-001/z_temp" },
              },
            },
          ],
          summary: { totalTags: 1, totalAssets: 1, enabledProtocols: ["mqtt", "modbus"] },
        },
      }),
    );

    expect(error).toBeInstanceOf(MiravoError);
    expect(error?.message).toContain('Running asset "probe-001" is exposed through mqtt');
    expect(error?.message).toContain("not modbus");
    expect(error?.fix).toContain("spawn a new probe asset");
    expect(error?.fix).toContain("apply it with modbus");
  });

  test("refuses S7 for an asset that is not running, since its DB number is not known yet", async () => {
    const modelPath = await writeTmpFile(
      "probe.asset.yaml",
      `schema_version: "2"
model:
  name: probe
members:
  z_temp:
    kind: variable
    data_type: Float
    access: read
`,
    );

    const error = await captureMiravoError(() =>
      buildDesiredStateFromModel({
        modelName: modelPath,
        catalog: createCatalog(),
        sourceHostname: "miravo.local",
        protocol: "s7",
        deviceName: "probe-001",
      }),
    );

    expect(error).toBeInstanceOf(MiravoError);
    expect(error?.message).toContain('Asset "probe-001" is not running');
    expect(error?.fix).toContain("then apply it with s7");
  });
});
