import { describe, expect, test } from "bun:test";
import { MiravoError, type MiravoTemplate } from "@miravo/shared";
import type { ApplyDesiredState } from "./le-apply.ts";
import { LE_DRIVER_IDS, LE_DRIVER_NAMES } from "./le-drivers.ts";
import { buildLeExport } from "./le-template-exporter.ts";

function makeOpcuaDevice(): ApplyDesiredState["devices"][number] {
  return {
    assetId: "pump-001",
    modelName: "pump",
    protocol: "opcua",
    deviceName: "pump-001",
    browsePath: "area/line/pump-001",
    endpoint: { host: "miravo.local", port: 4840 },
    properties: [
      { Key: "ServerURL", Value: "opc.tcp://miravo.local:4840" },
      { Key: "SecurityPolicy", Value: "0" },
      { Key: "SecurityMode", Value: "0" },
    ],
    tags: [
      {
        name: "ns=1;s=area/line/pump-001/rpm",
        tagName: "rpm",
        valueType: "float32",
        properties: [],
        unsPath: "area/line/pump-001/rpm",
        access: "read",
      },
      {
        name: "ns=1;s=area/line/pump-001/running",
        tagName: "running",
        valueType: "boolean",
        properties: [],
        unsPath: "area/line/pump-001/running",
        access: "read",
      },
    ],
  };
}

function makeModbusDevice(): ApplyDesiredState["devices"][number] {
  return {
    assetId: "tank-001",
    modelName: "tank",
    protocol: "modbus",
    deviceName: "tank-001",
    browsePath: "area/line/tank-001",
    endpoint: { host: "miravo.local", port: 1502 },
    properties: [
      { Key: "networkAddress", Value: "miravo.local" },
      { Key: "networkPort", Value: "1502" },
      { Key: "stationId", Value: "0" },
    ],
    tags: [
      {
        name: "H",
        tagName: "level",
        valueType: "float32",
        properties: [
          { Key: "address", Value: "0" },
          { Key: "count", Value: "1" },
        ],
        unsPath: "area/line/tank-001/level",
        access: "read",
      },
    ],
  };
}

function makeMqttDevice(): ApplyDesiredState["devices"][number] {
  return {
    assetId: "motor-001",
    modelName: "motor",
    protocol: "mqtt",
    deviceName: "motor-001",
    browsePath: "area/line/motor-001",
    endpoint: { host: "miravo.local", port: 1883 },
    properties: [
      { Key: "BrokerAddress", Value: "miravo.local" },
      { Key: "Port", Value: "1883" },
    ],
    tags: [
      {
        name: "area/line/motor-001/speed",
        tagName: "speed",
        valueType: "float32",
        properties: [],
        unsPath: "area/line/motor-001/speed",
        access: "read",
      },
    ],
  };
}

const PUMP_MODEL_JSON = [
  {
    id: "aaaaaaaa-0000-0000-0000-000000000001",
    name: "PUMP",
    version: 3,
    dynamicAttributes: [
      {
        id: "bbbbbbbb-0000-0000-0000-000000000001",
        name: "rpm",
        dataType: "float",
        schemaId: "dddddddd-0000-0000-0000-000000000001",
        unit: "rpm",
        skipParentKey: false,
        topicExpression: "custom.topic.{device}.rpm",
        topic: "",
      },
    ],
    staticAttributes: [
      {
        id: "cccccccc-0000-0000-0000-000000000001",
        key: "miravo",
        value: "__miravo_placeholder__",
        type: 0,
      },
      {
        id: "cccccccc-0000-0000-0000-000000000002",
        key: "uns_path",
        value: "__miravo_placeholder__",
        type: 0,
      },
    ],
    parameters: [{ name: "device", value: "" }],
  },
];

const ISA95_TEMPLATE: MiravoTemplate = {
  kind: "MiravoTemplate",
  version: "1",
  name: "factory",
  namespace: { enterprise: "acme", site: "plant_1" },
  areas: [
    {
      name: "area",
      lines: [{ name: "line", assets: [{ model: "pump", count: 1, variation: 0 }] }],
    },
  ],
};

const FLAT_TEMPLATE: MiravoTemplate = {
  ...ISA95_TEMPLATE,
  namespace: { prefix: "factory" },
};

const TEMPLATE_WITHOUT_NAMESPACE: MiravoTemplate = {
  kind: "MiravoTemplate",
  version: "1",
  name: "factory",
  areas: [
    {
      name: "area",
      lines: [{ name: "line", assets: [{ model: "pump", count: 1, variation: 0 }] }],
    },
  ],
};

const pumpModelJson = PUMP_MODEL_JSON[0];
if (!pumpModelJson) throw new Error("expected PUMP_MODEL_JSON fixture");

const ENV_MODEL_JSON = [
  {
    ...pumpModelJson,
    staticAttributes: [
      { id: "env-enterprise", key: "enterprise", value: "<>", type: 0 },
      { id: "env-site", key: "site", value: "<>", type: 0 },
      { id: "env-prefix", key: "prefix", value: "<>", type: 0 },
      { id: "env-area", key: "area", value: "<>", type: 0 },
      { id: "env-line", key: "line", value: "<>", type: 0 },
      ...pumpModelJson.staticAttributes,
    ],
  },
];

function makeDesiredState(
  devices: ApplyDesiredState["devices"],
  modelJson: unknown[] = PUMP_MODEL_JSON,
  template?: MiravoTemplate,
): ApplyDesiredState {
  const modelName = devices[0]?.modelName ?? "pump";
  const desired = {
    devices,
    models: [{ name: modelName.toUpperCase(), leDtJson: modelJson }],
    assets: devices.map((d) => ({
      assetId: d.assetId,
      modelName: d.modelName,
      dtInstanceName: d.assetId,
      dtModelName: d.modelName.toUpperCase(),
      boundDeviceName: d.deviceName,
      browsePath: d.browsePath,
      areaName: "area",
      lineName: "line",
    })),
  };
  return template ? { ...desired, template } : desired;
}

describe("buildLeExport — JSON template", () => {
  test("top-level keys are devicehub, dtwin, stats", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as Record<string, unknown>;
    expect(Object.keys(tpl).sort()).toEqual(["devicehub", "dtwin", "stats"]);
  });

  test("device uses driverId, not driverName, for each protocol", () => {
    const cases = [
      { protocol: "opcua", device: makeOpcuaDevice(), model: PUMP_MODEL_JSON },
      {
        protocol: "modbus",
        device: makeModbusDevice(),
        model: PUMP_MODEL_JSON.map((m) => ({ ...m, name: "TANK" })),
      },
      {
        protocol: "mqtt",
        device: makeMqttDevice(),
        model: PUMP_MODEL_JSON.map((m) => ({ ...m, name: "MOTOR" })),
      },
    ] as const;
    for (const { protocol, device, model } of cases) {
      const { templateJson } = buildLeExport(
        makeDesiredState([device], [...model]),
        "demo",
        "instance-a",
      );
      const tpl = JSON.parse(templateJson) as {
        devicehub: { Devs: Array<{ Dev: Record<string, unknown> }> };
      };
      const [first] = tpl.devicehub.Devs;
      expect({ protocol, driverId: first?.Dev["driverId"] }).toEqual({
        protocol,
        driverId: LE_DRIVER_IDS[protocol],
      });
      expect(first?.Dev["driverName"]).toBeUndefined();
    }
  });

  test("registers count matches tag count", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      devicehub: { Devs: Array<{ Registers: unknown[] }> };
    };
    expect(tpl.devicehub.Devs[0]?.Registers).toHaveLength(2);
  });

  test("device is stopped by default", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      devicehub: { Devs: Array<{ Dev: Record<string, unknown> }> };
    };
    expect(tpl.devicehub.Devs[0]?.Dev["stopped"]).toBe(true);
  });

  test("stats devices match devicehub devices by name", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      devicehub: { Devs: Array<{ Dev: { name: string } }> };
      stats: { devices: Array<{ name: string }> };
    };
    const dhNames = tpl.devicehub.Devs.map((d) => d.Dev.name);
    const statNames = tpl.stats.devices.map((d) => d.name);
    expect(statNames).toEqual(dhNames);
  });
});

describe("buildLeExport — model transformation", () => {
  test("strips version from model objects", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as { dtwin: { models: Array<Record<string, unknown>> } };
    const [model] = tpl.dtwin.models;
    expect(model?.["version"]).toBeUndefined();
  });

  test("upgrades bare {name,value} parameters to full form with id/ownerId/ownerType", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { models: Array<{ parameters: Array<Record<string, unknown>> }> };
    };
    const [model] = tpl.dtwin.models;
    const [param] = model?.parameters ?? [];
    expect(typeof param?.["id"]).toBe("string");
    expect(param?.["ownerType"]).toBe(2);
  });

  test("packs this instance and the template into the model's miravo marker", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "my-template",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { models: Array<{ staticAttributes: Array<{ key: string; value: string }> }> };
    };
    const [model] = tpl.dtwin.models;
    expect(model?.staticAttributes.find((a) => a.key === "miravo")?.value).toBe(
      "instance-a:my-template",
    );
  });

  test("keeps the uns_path placeholder unresolved at model level", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { models: Array<{ staticAttributes: Array<{ key: string; value: string }> }> };
    };
    const [model] = tpl.dtwin.models;
    expect(model?.staticAttributes.find((a) => a.key === "uns_path")?.value).toBe(
      "__miravo_placeholder__",
    );
  });

  test("replaces $param.* references with N/A", () => {
    const [pumpModelBase] = PUMP_MODEL_JSON;
    const modelWithParam = [
      {
        ...pumpModelBase,
        staticAttributes: [{ id: "x", key: "label", value: "$param.device", type: 0 }],
      },
    ];
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()], modelWithParam),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { models: Array<{ staticAttributes: Array<{ key: string; value: string }> }> };
    };
    expect(tpl.dtwin.models[0]?.staticAttributes[0]?.value).toBe("N/A");
  });

  test("strips topicExpression from model dynamicAttributes", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { models: Array<{ dynamicAttributes: Array<Record<string, unknown>> }> };
    };
    const [model] = tpl.dtwin.models;
    const [dynAttr] = model?.dynamicAttributes ?? [];
    expect(dynAttr?.["topicExpression"]).toBeUndefined();
  });

  test("sanitizes unit chars rejected by LE (/, ^, %)", () => {
    const [pumpModelBase] = PUMP_MODEL_JSON;
    const modelWithBadUnit = [
      {
        ...pumpModelBase,
        dynamicAttributes: [
          {
            id: "bb",
            name: "flow",
            dataType: "float",
            unit: "m^3/h",
            skipParentKey: false,
            topic: "",
          },
        ],
      },
    ];
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()], modelWithBadUnit),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { models: Array<{ dynamicAttributes: Array<{ unit: string }> }> };
    };
    expect(tpl.dtwin.models[0]?.dynamicAttributes[0]?.unit).toBe("m3h");
  });
});

describe("buildLeExport — asset objects", () => {
  test("asset packs this instance, the template and its asset id into the miravo marker", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { instances: Array<{ staticAttributes: Array<{ key: string; value: string }> }> };
    };
    const instAttr = tpl.dtwin.instances[0]?.staticAttributes.find((a) => a.key === "miravo");
    expect(instAttr?.value).toBe("instance-a:demo:pump-001");
  });

  test("asset overrides ISA-95 env keys with resolved values", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()], ENV_MODEL_JSON, ISA95_TEMPLATE),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { instances: Array<{ staticAttributes: Array<{ key: string; value: string }> }> };
    };
    const values = new Map(
      tpl.dtwin.instances[0]?.staticAttributes.map((attr) => [attr.key, attr.value]),
    );

    expect(values.get("enterprise")).toBe("acme");
    expect(values.get("site")).toBe("plant_1");
    expect(values.get("area")).toBe("area");
    expect(values.get("line")).toBe("line");
  });

  test("asset overrides flat env keys without site or enterprise", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()], ENV_MODEL_JSON, FLAT_TEMPLATE),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { instances: Array<{ staticAttributes: Array<{ key: string; value: string }> }> };
    };
    const values = new Map(
      tpl.dtwin.instances[0]?.staticAttributes.map((attr) => [attr.key, attr.value]),
    );

    expect(values.get("prefix")).toBe("factory");
    expect(values.get("area")).toBe("area");
    expect(values.get("line")).toBe("line");
    expect(values.get("enterprise")).toBe("<>");
    expect(values.get("site")).toBe("<>");
  });

  test("namespace-less template leaves env-looking static attrs untouched", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()], ENV_MODEL_JSON, TEMPLATE_WITHOUT_NAMESPACE),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { instances: Array<{ staticAttributes: Array<{ key: string; value: string }> }> };
    };
    const values = new Map(
      tpl.dtwin.instances[0]?.staticAttributes.map((attr) => [attr.key, attr.value]),
    );

    expect(values.get("prefix")).toBe("<>");
    expect(values.get("area")).toBe("<>");
    expect(values.get("line")).toBe("<>");
  });

  test("asset uses LE-safe underscore names for topic and device parameter", () => {
    const base = makeDesiredState([makeOpcuaDevice()]);
    const [baseInstance] = base.assets;
    if (!baseInstance) throw new Error("expected test asset");
    const desired: ApplyDesiredState = {
      ...base,
      assets: [
        {
          ...baseInstance,
          dtInstanceName: "pump_001",
          boundDeviceName: "pump_001",
        },
      ],
    };

    const { templateJson } = buildLeExport(desired, "demo", "instance-a");
    const tpl = JSON.parse(templateJson) as {
      dtwin: {
        instances: Array<{
          name: string;
          topic: string;
          parameters: Array<{ name: string; value: string }>;
          staticAttributes: Array<{ key: string; value: string }>;
        }>;
      };
    };
    const [asset] = tpl.dtwin.instances;
    const deviceParam = asset?.parameters.find((p) => p.name === "device");
    const miravoMarker = asset?.staticAttributes.find((a) => a.key === "miravo");

    expect(asset?.name).toBe("pump_001");
    expect(asset?.topic).toBe("digitaltwins.pump.pump_001");
    expect(deviceParam?.value).toBe("pump_001");
    expect(miravoMarker?.value).toBe("instance-a:demo:pump-001");
  });

  test("asset topicExpression preserves the model topicExpression", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: {
        instances: Array<{
          dynamicAttributes: Array<{ topicExpression: string; name: string; schemaId: string }>;
        }>;
      };
    };
    const [asset] = tpl.dtwin.instances;
    const [dynAttr] = asset?.dynamicAttributes ?? [];
    expect(dynAttr?.topicExpression).toBe("custom.topic.{device}.rpm");
    expect(dynAttr?.schemaId).toBe("dddddddd-0000-0000-0000-000000000001");
  });

  test("asset topicExpression falls back to devicehub alias formula", () => {
    const [pumpModelBase] = PUMP_MODEL_JSON;
    const modelWithoutTopicExpression = [
      {
        ...pumpModelBase,
        dynamicAttributes: [
          {
            id: "bbbbbbbb-0000-0000-0000-000000000001",
            name: "rpm",
            dataType: "float",
            unit: "rpm",
            skipParentKey: false,
            topic: "",
          },
        ],
      },
    ];
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()], modelWithoutTopicExpression),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: {
        instances: Array<{ dynamicAttributes: Array<{ topicExpression: string; name: string }> }>;
      };
    };
    const [asset] = tpl.dtwin.instances;
    const [dynAttr] = asset?.dynamicAttributes ?? [];
    expect(dynAttr?.topicExpression).toBe(`devicehub.alias.{device}.${dynAttr?.name}`);
  });

  test("asset {device} parameter is overridden with the bound device name", () => {
    const { templateJson } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      dtwin: { instances: Array<{ parameters: Array<{ name: string; value: string }> }> };
    };
    const deviceParam = tpl.dtwin.instances[0]?.parameters.find((p) => p.name === "device");
    expect(deviceParam?.value).toBe("pump-001");
  });

  test("throws when asset references a missing model", () => {
    const desired: ApplyDesiredState = {
      devices: [makeOpcuaDevice()],
      models: [],
      assets: [
        {
          assetId: "pump-001",
          modelName: "pump",
          dtInstanceName: "pump-001",
          dtModelName: "PUMP",
          boundDeviceName: "pump-001",
          browsePath: "area/line/pump-001",
          areaName: "area",
          lineName: "line",
        },
      ],
    };
    let captured: MiravoError | undefined;
    try {
      buildLeExport(desired, "demo", "instance-a");
    } catch (error) {
      if (error instanceof MiravoError) captured = error;
    }
    expect(captured).toBeInstanceOf(MiravoError);
    expect(captured?.fix).toContain("desired state");
  });
});

const CSV_COLUMN_COUNT = 18;

function parseCSVRow(row: string): string[] {
  const cols: string[] = [];
  let i = 0;
  while (i <= row.length) {
    if (row[i] === '"') {
      let field = "";
      i++;
      while (i < row.length) {
        if (row[i] === '"' && row[i + 1] === '"') {
          field += '"';
          i += 2;
        } else if (row[i] === '"') {
          i++;
          break;
        } else {
          field += row[i++];
        }
      }
      cols.push(field);
      if (row[i] === ",") i++;
    } else {
      const end = row.indexOf(",", i);
      if (end === -1) {
        cols.push(row.slice(i));
        break;
      }
      cols.push(row.slice(i, end));
      i = end + 1;
    }
  }
  return cols;
}

function parseCSV(csv: string): string[][] {
  return csv.trim().split("\n").map(parseCSVRow);
}

describe("buildLeExport — CSV structure", () => {
  test("header and every row have 18 columns for each protocol", () => {
    const cases = [
      { protocol: "opcua", device: makeOpcuaDevice(), model: PUMP_MODEL_JSON },
      {
        protocol: "modbus",
        device: makeModbusDevice(),
        model: PUMP_MODEL_JSON.map((m) => ({ ...m, name: "TANK" })),
      },
      {
        protocol: "mqtt",
        device: makeMqttDevice(),
        model: PUMP_MODEL_JSON.map((m) => ({ ...m, name: "MOTOR" })),
      },
    ];
    for (const { protocol, device, model } of cases) {
      const { tagsCSV } = buildLeExport(makeDesiredState([device], model), "demo", "instance-a");
      const [header, ...rows] = parseCSV(tagsCSV);
      expect({ protocol, header: header?.length }).toEqual({ protocol, header: CSV_COLUMN_COUNT });
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows)
        expect({ protocol, columns: row.length }).toEqual({ protocol, columns: CSV_COLUMN_COUNT });
    }
  });

  test("Modbus rows carry address and count", () => {
    const modbusModel = PUMP_MODEL_JSON.map((m) => ({ ...m, name: "TANK" }));
    const { tagsCSV } = buildLeExport(
      makeDesiredState([makeModbusDevice()], modbusModel),
      "demo",
      "instance-a",
    );
    const rows = parseCSV(tagsCSV).slice(1);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row?.[14]).toBe("0");
    expect(row?.[15]).toBe("1");
  });

  test("CSV driverName uses human-readable names, not IDs", () => {
    const { tagsCSV } = buildLeExport(makeDesiredState([makeOpcuaDevice()]), "demo", "instance-a");
    const rows = parseCSV(tagsCSV).slice(1);
    expect(rows[0]?.[2]).toBe(LE_DRIVER_NAMES.opcua);
  });

  test("deviceId in CSV matches the device id in the JSON template", () => {
    const { templateJson, tagsCSV } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as { devicehub: { Devs: Array<{ Dev: { id: string } }> } };
    const deviceId = tpl.devicehub.Devs[0]?.Dev.id;

    const rows = parseCSV(tagsCSV).slice(1);
    expect(rows[0]?.[0]).toBe(deviceId);
  });

  test("registerId in CSV matches the register id in the JSON template", () => {
    const { templateJson, tagsCSV } = buildLeExport(
      makeDesiredState([makeOpcuaDevice()]),
      "demo",
      "instance-a",
    );
    const tpl = JSON.parse(templateJson) as {
      devicehub: { Devs: Array<{ Registers: Array<{ id: string }> }> };
    };
    const [firstDev] = tpl.devicehub.Devs;
    const registerIds = firstDev?.Registers.map((r) => r.id) ?? [];

    const rows = parseCSV(tagsCSV).slice(1);
    const csvRegisterIds = rows.map((row) => row[7]);
    expect(csvRegisterIds).toEqual(registerIds);
  });

  test("CSV value with comma is quoted", () => {
    const deviceWithComma = {
      ...makeOpcuaDevice(),
      tags: [
        {
          name: "ns=1;s=area,line/pump/rpm",
          tagName: "rpm",
          valueType: "float32",
          properties: [],
          unsPath: "area,line/pump/rpm",
          access: "read" as const,
        },
      ],
    };
    const { tagsCSV } = buildLeExport(makeDesiredState([deviceWithComma]), "demo", "instance-a");
    const [, row] = parseCSV(tagsCSV);
    expect(row).toHaveLength(CSV_COLUMN_COUNT);
    const lines = tagsCSV.trim().split("\n");
    expect(lines[1]).toContain('"');
  });
});
