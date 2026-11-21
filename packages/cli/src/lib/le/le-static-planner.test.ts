import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { createTmpFileUtils } from "@miravo/core/test-tmp-utils";
import { buildRegisterMap } from "@miravo/modbus";
import { MiravoError } from "@miravo/shared";
import { createRuntimeTemplateLoader } from "../../commands/start/template-loader.ts";
import { buildDesiredStateFromTemplate, skippedAssetProtocols } from "./le-static-planner.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-le-static-planner"),
);

afterEach(async () => {
  await cleanupTmpDir();
});

async function captureMiravoError(fn: () => Promise<unknown>): Promise<MiravoError | undefined> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof MiravoError) return error;
    throw error;
  }
  return undefined;
}

function createCatalog(): ContentCatalog {
  return new ContentCatalog({
    cwd: tmpDir,
    miravoHome: resolve(tmpDir, ".miravo-home"),
  });
}

const PUMP_MODEL = `schema_version: "2"
model:
  name: pump
members:
  rpm:
    kind: variable
    data_type: Float
    access: read
  running:
    kind: variable
    data_type: Boolean
    access: read
  label:
    kind: property
    data_type: String
    access: read
    default: "pump-a"
`;

const TANK_MODEL = `schema_version: "2"
model:
  name: tank
members:
  level:
    kind: variable
    data_type: Float
    access: read
  active:
    kind: variable
    data_type: Boolean
    access: read
  pulses:
    kind: variable
    data_type: UInt16
    access: read
  note:
    kind: property
    data_type: String
    access: read
    default: "tank-a"
`;

const CENTRIFUGAL_PUMP_MODEL = `schema_version: "2"
model:
  name: centrifugal-pump
members:
  rpm:
    kind: variable
    data_type: Float
    access: read
  running:
    kind: variable
    data_type: Boolean
    access: read
`;

describe("buildDesiredStateFromTemplate", () => {
  test("builds desired devices/tags/models/assets with per-asset protocol scope", async () => {
    const templatePath = await writeTmpFile(
      "scope-template.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: scope-template
protocols:
  mqtt: {}
  opcua: {}
  modbus:
    port: 1502
areas:
  - name: area_a
    protocol_scope: [mqtt]
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 2
  - name: area_b
    lines:
      - name: line_b
        protocol_scope: [modbus]
        assets:
          - model: tank
            count: 1
          - model: pump
            count: 1
            protocol_scope: [opcua]
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);
    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
    });

    expect(result.templateId).toBe("scope-template");
    expect(result.desired.devices).toHaveLength(4);
    expect(result.desired.assets).toHaveLength(4);
    expect(result.desired.models.map((model) => model.name).sort()).toEqual(["PUMP", "TANK"]);

    const protocolByAsset = new Map(
      result.desired.devices.map((device) => [device.assetId, device.protocol]),
    );
    expect(protocolByAsset.get("scope-template-pump-001")).toBe("mqtt");
    expect(protocolByAsset.get("scope-template-pump-002")).toBe("mqtt");
    expect(protocolByAsset.get("scope-template-tank-001")).toBe("modbus");
    expect(protocolByAsset.get("scope-template-pump-003")).toBe("opcua");

    const mqttDevice = result.desired.devices.find(
      (device) => device.assetId === "scope-template-pump-001",
    );
    expect(mqttDevice?.deviceName).toBe("scope_template_pump_001");
    expect(mqttDevice?.endpoint).toEqual({ host: "source.example.local", port: 1883 });
    expect(mqttDevice?.browsePath).toBe("area_a/line_a/scope-template-pump-001");
    expect(mqttDevice?.tags[0]?.name).toBe("area_a/line_a/scope-template-pump-001/rpm");
    expect(mqttDevice?.tags[0]?.unsPath).toBe("area_a/line_a/scope-template-pump-001/rpm");
    expect(mqttDevice?.tags[0]?.access).toBe("read");
    expect(mqttDevice?.properties).toEqual([
      { Key: "Address", Value: "source.example.local" },
      { Key: "BrokerAddress", Value: "source.example.local" },
      { Key: "Port", Value: "1883" },
      { Key: "EnableTLS", Value: "1" },
    ]);

    const modbusDevice = result.desired.devices.find(
      (device) => device.assetId === "scope-template-tank-001",
    );
    expect(modbusDevice?.endpoint).toEqual({ host: "source.example.local", port: 1502 });
    expect(modbusDevice?.browsePath).toBe("area_b/line_b/scope-template-tank-001");
    expect(modbusDevice?.tags.map((tag) => tag.tagName)).toEqual(["level", "active", "pulses"]);
    expect(modbusDevice?.tags[0]?.unsPath).toBe("area_b/line_b/scope-template-tank-001/level");
    expect(modbusDevice?.tags[0]?.access).toBe("read");
    expect(
      modbusDevice?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "address")?.Value,
      ),
    ).toEqual(["0", "2", "3"]);
    expect(
      modbusDevice?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "count")?.Value,
      ),
    ).toEqual(["1", "1", "1"]);
    expect(
      modbusDevice?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "pollingInterval")?.Value,
      ),
    ).toEqual(["1000", "1000", "1000"]);
    expect(modbusDevice?.properties).toEqual([
      { Key: "Zero-Based Addressing", Value: "1" },
      { Key: "networkAddress", Value: "source.example.local" },
      { Key: "networkPort", Value: "1502" },
      { Key: "stationId", Value: "0" },
    ]);

    const opcuaDevice = result.desired.devices.find(
      (device) => device.assetId === "scope-template-pump-003",
    );
    expect(opcuaDevice?.endpoint).toEqual({ host: "source.example.local", port: 4840 });
    expect(opcuaDevice?.browsePath).toBe("area_b/line_b/scope-template-pump-003");
    expect(opcuaDevice?.tags[0]?.name).toBe("ns=1;s=area_b/line_b/scope-template-pump-003/rpm");
    expect(opcuaDevice?.tags[0]?.unsPath).toBe("area_b/line_b/scope-template-pump-003/rpm");
    expect(opcuaDevice?.tags[0]?.access).toBe("read");
    expect(opcuaDevice?.properties).toEqual([
      { Key: "ServerURL", Value: "opc.tcp://source.example.local:4840" },
      { Key: "SecurityPolicy", Value: "0" },
      { Key: "SecurityMode", Value: "0" },
    ]);

    const mqttAsset = result.desired.assets.find((i) => i.assetId === "scope-template-pump-001");
    expect(mqttAsset?.dtInstanceName).toBe("scope_template_pump_001");
    expect(mqttAsset?.boundDeviceName).toBe("scope_template_pump_001");
    expect(mqttAsset?.browsePath).toBe("area_a/line_a/scope-template-pump-001");
    expect(mqttAsset?.areaName).toBe("area_a");
    expect(mqttAsset?.lineName).toBe("line_a");
    const opcuaAsset = result.desired.assets.find((i) => i.assetId === "scope-template-pump-003");
    expect(opcuaAsset?.browsePath).toBe("area_b/line_b/scope-template-pump-003");

    const tankModel = result.desired.models.find((model) => model.name === "TANK");
    expect(Array.isArray(tankModel?.leDtJson)).toBe(true);
  });

  test("gives each asset its own controller host and MQTT devices the plant broker", async () => {
    const templatePath = await writeTmpFile(
      "hosts.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: hosts
protocols:
  mqtt: {}
  opcua: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - { model: pump, id: pump-a, protocol_scope: [opcua] }
          - { model: pump, id: pump-b, protocol_scope: [mqtt] }
`,
    );
    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "{asset}.plant.internal",
    });

    expect(
      result.desired.devices.map((device) => [
        device.assetId,
        device.endpoint.host,
        device.properties[0],
      ]),
    ).toEqual([
      [
        "hosts-pump-a",
        "pump-a.plant.internal",
        { Key: "ServerURL", Value: "opc.tcp://pump-a.plant.internal:4840" },
      ],
      ["hosts-pump-b", "mqtt.plant.internal", { Key: "Address", Value: "mqtt.plant.internal" }],
    ]);
  });

  test("filters out single-protocol assets that do not match --protocol", async () => {
    const templatePath = await writeTmpFile(
      "protocol-filter.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: protocol-filter
protocols:
  mqtt: {}
  modbus: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: tank
            count: 1
            protocol_scope: [mqtt]
          - model: tank
            count: 1
            protocol_scope: [modbus]
`,
    );

    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      protocol: "modbus",
    });

    expect(result.desired.devices.map((device) => device.assetId)).toEqual([
      "protocol-filter-tank-002",
    ]);
    expect(result.desired.devices[0]?.protocol).toBe("modbus");
    expect(result.desired.devices[0]?.browsePath).toBe("area_a/line_a/protocol-filter-tank-002");
    expect(result.skippedAssets.map((asset) => asset.assetId)).toEqual([
      "protocol-filter-tank-001",
    ]);
    expect(skippedAssetProtocols(result.skippedAssets)).toEqual(["mqtt"]);
  });

  test("sanitizes caller template id into runtime ids and LE alias prefixes", async () => {
    const templatePath = await writeTmpFile(
      "entry.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: Shared Entry
protocols:
  mqtt: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      templateId: "acme/line-a",
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
    });

    expect(result.templateId).toBe("acme-line-a");
    expect(result.desired.devices[0]?.assetId).toBe("acme-line-a-pump-001");
    expect(result.desired.devices[0]?.deviceName).toBe("acme_line_a_pump_001");
    expect(result.desired.devices[0]?.browsePath).toBe("area_a/line_a/acme-line-a-pump-001");
  });

  test("shares counters across template-scoped prefixes with the same derived suffix", async () => {
    const templatePath = await writeTmpFile(
      "shared-suffix.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: Shared Suffix
protocols:
  mqtt: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
          - model: centrifugal-pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);
    await writeTmpFile("centrifugal-pump.asset.yaml", CENTRIFUGAL_PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      templateId: "acme/line-a",
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
    });

    expect(result.desired.devices.map((device) => device.assetId)).toEqual([
      "acme-line-a-pump-001",
      "acme-line-a-pump-002",
    ]);
    expect(result.desired.devices.map((device) => device.deviceName)).toEqual([
      "acme_line_a_pump_001",
      "acme_line_a_pump_002",
    ]);
  });

  test("matches live manifest tags with template-scoped runtime ids", async () => {
    const templatePath = await writeTmpFile(
      "entry.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: Shared Entry
protocols:
  mqtt: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      templateId: "acme/line-a",
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      liveManifest: {
        template: "acme/line-a",
        generatedAt: new Date().toISOString(),
        protocols: { mqtt: { enabled: true, port: 1883 } },
        tags: [
          {
            asset: "acme-line-a-pump-001",
            browsePath: "runtime/line/acme-line-a-pump-001",
            member: "rpm",
            model: "pump",
            dataType: "Float",
            access: "read",
            kind: "variable",
            protocols: {
              mqtt: { topic: "runtime/line/acme-line-a-pump-001/rpm" },
            },
          },
          {
            asset: "acme-line-a-pump-001",
            browsePath: "runtime/line/acme-line-a-pump-001",
            member: "running",
            model: "pump",
            dataType: "Boolean",
            access: "read",
            kind: "variable",
            protocols: {
              mqtt: { topic: "runtime/line/acme-line-a-pump-001/running" },
            },
          },
        ],
        summary: { totalTags: 2, totalAssets: 1, enabledProtocols: ["mqtt"] },
      },
    });

    expect(result.desired.devices[0]?.assetId).toBe("acme-line-a-pump-001");
    expect(result.desired.devices[0]?.browsePath).toBe("runtime/line/acme-line-a-pump-001");
    expect(result.desired.devices[0]?.tags.map((tag) => tag.name)).toEqual([
      "runtime/line/acme-line-a-pump-001/rpm",
      "runtime/line/acme-line-a-pump-001/running",
    ]);
  });

  test("fails with actionable tip when an explicit asset is not exposed through --protocol", async () => {
    const templatePath = await writeTmpFile(
      "protocol-filter-instance.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: protocol-filter-instance
protocols:
  mqtt: {}
  modbus: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: tank
            count: 1
            protocol_scope: [mqtt]
          - model: tank
            count: 1
            protocol_scope: [modbus]
`,
    );

    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const error = await captureMiravoError(() =>
      buildDesiredStateFromTemplate({
        templatePath,
        catalog: createCatalog(),
        sourceHostname: "source.example.local",
        protocol: "modbus",
        filters: { asset: "protocol-filter-instance-tank-001" },
      }),
    );

    expect(error).toBeInstanceOf(MiravoError);
    expect(error?.message).toContain(
      'Asset "protocol-filter-instance-tank-001" is exposed through mqtt',
    );
    expect(error?.message).toContain("not modbus");
    expect(error?.fix).toContain("spawn a new tank asset");
    expect(error?.fix).toContain("apply it with modbus");
  });

  test("matches explicit asset filters against template-scoped runtime ids", async () => {
    const templatePath = await writeTmpFile(
      "protocol-filter-instance-prefixed.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: protocol-filter-instance-prefixed
protocols:
  mqtt: {}
  modbus: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: tank
            count: 1
            protocol_scope: [mqtt]
          - model: tank
            count: 1
            protocol_scope: [modbus]
`,
    );

    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const error = await captureMiravoError(() =>
      buildDesiredStateFromTemplate({
        templatePath,
        templateId: "smart-factory",
        catalog: createCatalog(),
        sourceHostname: "source.example.local",
        protocol: "modbus",
        filters: { asset: "smart-factory-tank-001" },
      }),
    );

    expect(error).toBeInstanceOf(MiravoError);
    expect(error?.message).toContain('Asset "smart-factory-tank-001" is exposed through mqtt');
    expect(error?.message).toContain("not modbus");
  });

  test("fails bulk apply when --protocol is out of scope for every asset", async () => {
    const templatePath = await writeTmpFile(
      "protocol-filter-bulk.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: protocol-filter-bulk
protocols:
  mqtt: {}
  opcua: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: tank
            count: 1
            protocol_scope: [mqtt]
          - model: tank
            count: 1
            protocol_scope: [opcua]
`,
    );

    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const error = await captureMiravoError(() =>
      buildDesiredStateFromTemplate({
        templatePath,
        catalog: createCatalog(),
        sourceHostname: "source.example.local",
        protocol: "modbus",
      }),
    );

    expect(error).toBeInstanceOf(MiravoError);
    expect(error?.message).toContain("--protocol modbus is not in scope for any asset");
    expect(error?.message).toContain("mqtt, opcua");
    expect(error?.fix).toContain("scope assets to modbus in the template");
  });

  test("plans Modbus addresses in runtime register-map order", async () => {
    const templatePath = await writeTmpFile(
      "modbus-order.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: modbus-order
protocols:
  modbus: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: tank
            count: 1
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);
    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
    });

    const pumpDevice = result.desired.devices.find(
      (device) => device.assetId === "modbus-order-pump-001",
    );
    const tankDevice = result.desired.devices.find(
      (device) => device.assetId === "modbus-order-tank-001",
    );

    const pumpAddressByTag = new Map(
      pumpDevice?.tags.map((tag) => [
        tag.tagName,
        tag.properties.find((property) => property.Key === "address")?.Value,
      ]) ?? [],
    );
    const tankAddressByTag = new Map(
      tankDevice?.tags.map((tag) => [
        tag.tagName,
        tag.properties.find((property) => property.Key === "address")?.Value,
      ]) ?? [],
    );

    expect(pumpAddressByTag.get("rpm")).toBe("16");
    expect(pumpAddressByTag.get("running")).toBe("18");
    expect(tankAddressByTag.get("active")).toBe("2");
    expect(tankAddressByTag.get("level")).toBe("0");
    expect(tankAddressByTag.get("pulses")).toBe("3");

    const engine = createEngine({ factoryName: "modbus-order", seed: 42 });
    engine.setTemplateLoader(createRuntimeTemplateLoader(new Map()));
    expect((await engine.execute({ type: "loadTemplate", templatePath })).success).toBe(true);
    const runtimeMap = buildRegisterMap(engine.graph.snapshot());
    expect(runtimeMap.entries).toHaveLength(5);
    for (const entry of runtimeMap.entries) {
      const device = result.desired.devices.find((d) => d.assetId === entry.assetId);
      const tag = device?.tags.find((t) => t.tagName === entry.memberName);
      expect(tag?.properties.find((p) => p.Key === "address")?.Value).toBe(
        entry.registerAddress.toString(),
      );
    }
    await engine.stop();

    const filtered = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      filters: { asset: "modbus-order-pump-001" },
    });
    expect(filtered.desired.devices).toHaveLength(1);
    expect(
      filtered.desired.devices[0]?.tags.map(
        (tag) => tag.properties.find((p) => p.Key === "address")?.Value,
      ),
    ).toEqual(["16", "18"]);

    const modbusCounts = [...(pumpDevice?.tags ?? []), ...(tankDevice?.tags ?? [])].map(
      (tag) => tag.properties.find((property) => property.Key === "count")?.Value,
    );
    expect(modbusCounts).toEqual(["1", "1", "1", "1", "1"]);
  });

  test("uses live manifest Modbus addresses when a running source is available", async () => {
    const templatePath = await writeTmpFile(
      "live-modbus.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: live-modbus
protocols:
  modbus: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      liveManifest: {
        template: "live-modbus",
        generatedAt: new Date().toISOString(),
        protocols: { modbus: { enabled: true, port: 1502 } },
        tags: [
          {
            asset: "live-modbus-pump-001",
            browsePath: "runtime/line/live-modbus-pump-001",
            member: "rpm",
            model: "pump",
            dataType: "Float",
            access: "read",
            kind: "variable",
            protocols: {
              modbus: { address: 88, count: 2, registerType: "float32", access: "ro" },
            },
          },
          {
            asset: "live-modbus-pump-001",
            browsePath: "runtime/line/live-modbus-pump-001",
            member: "running",
            model: "pump",
            dataType: "Boolean",
            access: "read",
            kind: "variable",
            protocols: {
              modbus: { address: 90, count: 1, registerType: "boolean", access: "ro" },
            },
          },
        ],
        summary: { totalTags: 2, totalAssets: 1, enabledProtocols: ["modbus"] },
      },
    });

    const device = result.desired.devices[0];
    expect(device?.browsePath).toBe("runtime/line/live-modbus-pump-001");
    expect(device?.tags.map((tag) => tag.unsPath)).toEqual([
      "runtime/line/live-modbus-pump-001/rpm",
      "runtime/line/live-modbus-pump-001/running",
    ]);
    expect(
      device?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "address")?.Value,
      ),
    ).toEqual(["88", "90"]);
    expect(
      device?.tags.map((tag) => tag.properties.find((property) => property.Key === "count")?.Value),
    ).toEqual(["1", "1"]);
  });

  test("skips members not exposed by the live protocol manifest", async () => {
    const templatePath = await writeTmpFile(
      "live-mqtt.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: live-mqtt
protocols:
  mqtt: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      liveManifest: {
        template: "live-mqtt",
        generatedAt: new Date().toISOString(),
        protocols: { mqtt: { enabled: true, port: 1883 } },
        tags: [
          {
            asset: "live-mqtt-pump-001",
            browsePath: "runtime/line/live-mqtt-pump-001",
            member: "rpm",
            model: "pump",
            dataType: "Float",
            access: "read",
            kind: "variable",
            protocols: {
              mqtt: { topic: "runtime/line/live-mqtt-pump-001/rpm" },
            },
          },
        ],
        summary: { totalTags: 1, totalAssets: 1, enabledProtocols: ["mqtt"] },
      },
    });

    expect(result.desired.devices[0]?.tags.map((tag) => tag.tagName)).toEqual(["rpm"]);
  });

  test("falls back to static planning when live manifest has no matching asset", async () => {
    const templatePath = await writeTmpFile(
      "live-missing-instance.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: live-missing-instance
protocols:
  modbus: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      liveManifest: {
        template: "live-missing-instance",
        generatedAt: new Date().toISOString(),
        protocols: { modbus: { enabled: true, port: 1502 } },
        tags: [
          {
            asset: "other-001",
            browsePath: "runtime/line/other-001",
            member: "rpm",
            model: "pump",
            dataType: "Float",
            access: "read",
            kind: "variable",
            protocols: {
              modbus: { address: 88, count: 2, registerType: "float32", access: "ro" },
            },
          },
        ],
        summary: { totalTags: 1, totalAssets: 1, enabledProtocols: ["modbus"] },
      },
    });

    const device = result.desired.devices[0];
    expect(device?.assetId).toBe("live-missing-instance-pump-001");
    expect(device?.browsePath).toBe("area_a/line_a/live-missing-instance-pump-001");
    expect(
      device?.tags.map(
        (tag) => tag.properties.find((property) => property.Key === "address")?.Value,
      ),
    ).toEqual(["0", "2"]);
  });

  test("defaults to opcua when an asset resolves to several protocols including opcua", async () => {
    const templatePath = await writeTmpFile(
      "ambiguous-scope.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: ambiguous-scope
protocols:
  mqtt: {}
  opcua: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const notices: [string, string][] = [];
    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      onDefaultProtocol: (protocol, reason) => notices.push([protocol, reason]),
    });
    expect(result.desired.devices.map((d) => d.protocol)).toEqual(["opcua"]);
    expect(notices).toEqual([["opcua", "multiple-protocols"]]);
  });

  test("fails when an asset resolves to several protocols without opcua", async () => {
    const templatePath = await writeTmpFile(
      "ambiguous-scope-no-opcua.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: ambiguous-scope-no-opcua
protocols:
  mqtt: {}
  modbus: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );

    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const error = await captureMiravoError(() =>
      buildDesiredStateFromTemplate({
        templatePath,
        catalog: createCatalog(),
        sourceHostname: "source.example.local",
      }),
    );
    expect(error).toBeInstanceOf(MiravoError);
    expect(error?.message).toContain("resolved to multiple protocols");
    expect(error?.fix).toContain("--protocol mqtt or --protocol modbus");
  });

  test("rejects empty sourceHostname before touching the filesystem", async () => {
    const templatePath = `${tmpDir}/nonexistent.miravo.yaml`;

    const whitespaceError = await captureMiravoError(() =>
      buildDesiredStateFromTemplate({
        templatePath,
        catalog: createCatalog(),
        sourceHostname: "  ",
      }),
    );
    expect(whitespaceError).toBeInstanceOf(MiravoError);
    expect(whitespaceError?.fix).toContain("valid hostname");

    const emptyError = await captureMiravoError(() =>
      buildDesiredStateFromTemplate({
        templatePath,
        catalog: createCatalog(),
        sourceHostname: "",
      }),
    );
    expect(emptyError).toBeInstanceOf(MiravoError);
    expect(emptyError?.fix).toContain("valid hostname");
  });

  test("fails with actionable error when a referenced model is missing", async () => {
    const templatePath = await writeTmpFile(
      "missing-model.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: missing-model
protocols:
  mqtt: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: missing-pump
            count: 1
`,
    );

    try {
      await buildDesiredStateFromTemplate({
        templatePath,
        catalog: createCatalog(),
        sourceHostname: "source.example.local",
      });
      throw new Error("expected planner to throw for missing model");
    } catch (error) {
      expect(error).toBeInstanceOf(MiravoError);
      if (error instanceof MiravoError) {
        expect(error.message).toContain("missing-pump");
        expect(error.fix).toContain("missing-pump.asset.yaml");
      }
    }
  });

  test("live engine port overrides template port and is reported in portDecisions", async () => {
    const templatePath = await writeTmpFile(
      "live-port.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: live-port
protocols:
  mqtt:
    port: 1883
areas:
  - name: area_a
    protocol_scope: [mqtt]
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );
    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      livePorts: { mqtt: 1884 },
    });

    expect(result.desired.devices[0]?.endpoint).toEqual({
      host: "source.example.local",
      port: 1884,
    });
    expect(result.desired.devices[0]?.properties).toEqual([
      { Key: "Address", Value: "source.example.local" },
      { Key: "BrokerAddress", Value: "source.example.local" },
      { Key: "Port", Value: "1884" },
      { Key: "EnableTLS", Value: "1" },
    ]);
    expect(result.portDecisions).toEqual([
      { protocol: "mqtt", port: 1884, source: "live", templatePort: 1883 },
    ]);
  });

  test("exposed port overrides endpoint port but not the reported port decision", async () => {
    const templatePath = await writeTmpFile(
      "exposed-port.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: exposed-port
protocols:
  modbus:
    port: 1502
areas:
  - name: area_b
    protocol_scope: [modbus]
    lines:
      - name: line_b
        assets:
          - model: tank
            count: 1
`,
    );
    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "host.example.local",
      exposedPorts: { modbus: 5502 },
    });

    const device = result.desired.devices[0];
    expect(device?.endpoint).toEqual({ host: "host.example.local", port: 5502 });
    expect(device?.properties).toContainEqual({ Key: "networkPort", Value: "5502" });
    expect(result.portDecisions[0]?.port).toBe(1502);
  });

  test("falls back to template port when no live port for that protocol", async () => {
    const templatePath = await writeTmpFile(
      "fallback.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: fallback
protocols:
  mqtt:
    port: 1883
  modbus:
    port: 1502
areas:
  - name: area_a
    protocol_scope: [mqtt]
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
  - name: area_b
    protocol_scope: [modbus]
    lines:
      - name: line_b
        assets:
          - model: tank
            count: 1
`,
    );
    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);
    await writeTmpFile("tank.asset.yaml", TANK_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
      livePorts: { mqtt: 1884 },
    });

    const mqttDevice = result.desired.devices.find((d) => d.protocol === "mqtt");
    const modbusDevice = result.desired.devices.find((d) => d.protocol === "modbus");
    expect(mqttDevice?.endpoint.port).toBe(1884);
    expect(modbusDevice?.endpoint.port).toBe(1502);

    const decisionByProtocol = new Map(result.portDecisions.map((d) => [d.protocol, d]));
    expect(decisionByProtocol.get("mqtt")?.source).toBe("live");
    expect(decisionByProtocol.get("modbus")?.source).toBe("template");
  });

  test("uses template port and reports source=template when livePorts is omitted", async () => {
    const templatePath = await writeTmpFile(
      "no-live.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: no-live
protocols:
  mqtt:
    port: 1883
areas:
  - name: area_a
    protocol_scope: [mqtt]
    lines:
      - name: line_a
        assets:
          - model: pump
            count: 1
`,
    );
    await writeTmpFile("pump.asset.yaml", PUMP_MODEL);

    const result = await buildDesiredStateFromTemplate({
      templatePath,
      catalog: createCatalog(),
      sourceHostname: "source.example.local",
    });

    expect(result.desired.devices[0]?.endpoint.port).toBe(1883);
    expect(result.portDecisions).toEqual([
      { protocol: "mqtt", port: 1883, source: "template", templatePort: 1883 },
    ]);
  });
});
