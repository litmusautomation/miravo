import { describe, expect, test } from "bun:test";
import type {
  AssetNodeSnapshot,
  AvailableAdapter,
  MemberDefinition,
  MethodDefinition,
} from "@miravo/shared";
import { buildManifest } from "./manifest.ts";

function mockNode(
  id: string,
  browsePath: string[],
  model: string,
  memberDefs: Map<string, MemberDefinition>,
): AssetNodeSnapshot {
  const members = new Map<
    string,
    { value: number | string | boolean; timestamp: number; quality: "good" | "bad" | "uncertain" }
  >();
  for (const [name] of memberDefs) {
    members.set(name, { value: 0, timestamp: 0, quality: "good" });
  }
  return {
    id,
    assetType: model,
    modelNamespace: undefined,
    displayName: id,
    browsePath,
    memberDefs,
    methodDefs: new Map<string, MethodDefinition>(),
    members,
    parameters: {},
    operatingHours: 0,
    lifecycleStage: "running",
    activeFaults: new Set(),
  };
}

function makeAdapter(name: string, enabled: boolean, port?: number): AvailableAdapter {
  return {
    name,
    enabled,
    config: port !== undefined ? { port } : {},
  };
}

describe("buildManifest", () => {
  test("empty graph produces empty manifest", () => {
    const manifest = buildManifest({
      graph: { assets: new Map() },
      availableAdapters: [],
      adapterIntrospection: new Map(),
    });

    expect(manifest.summary.totalTags).toBe(0);
    expect(manifest.summary.totalAssets).toBe(0);
    expect(manifest.tags).toHaveLength(0);
  });

  test("builds tags from asset graph", () => {
    const memberDefs = new Map<string, MemberDefinition>([
      [
        "pressure",
        { kind: "variable", dataType: "Double", access: "read", unit: "bar", euRange: [0, 10] },
      ],
      [
        "serial",
        {
          kind: "property",
          dataType: "String",
          access: "read",
          unit: undefined,
          euRange: undefined,
        },
      ],
    ]);

    const node = mockNode("pump-001", ["site", "area", "pump-001"], "centrifugal-pump", memberDefs);

    const manifest = buildManifest({
      graph: { assets: new Map([["pump-001", node]]) },
      availableAdapters: [],
      adapterIntrospection: new Map(),
    });

    expect(manifest.summary.totalTags).toBe(2);
    expect(manifest.summary.totalAssets).toBe(1);

    const pressure = manifest.tags.find((s) => s.member === "pressure");
    expect(pressure).toBeDefined();
    expect(pressure?.asset).toBe("pump-001");
    expect(pressure?.browsePath).toBe("site/area/pump-001");
    expect(pressure?.model).toBe("centrifugal-pump");
    expect(pressure?.dataType).toBe("Double");
    expect(pressure?.unit).toBe("bar");
    expect(pressure?.access).toBe("read");

    const serial = manifest.tags.find((s) => s.member === "serial");
    expect(serial).toBeDefined();
    expect(serial?.asset).toBe("pump-001");
    expect(serial?.dataType).toBe("String");
    expect(serial?.unit).toBeUndefined();
  });

  test("joins OPC UA introspection data", () => {
    const memberDefs = new Map<string, MemberDefinition>([
      [
        "flow",
        { kind: "variable", dataType: "Double", access: "read", unit: "m3/h", euRange: undefined },
      ],
    ]);

    const node = mockNode("flow-001", ["plant", "flow-001"], "flow-meter", memberDefs);

    const opcuaData: Record<string, unknown> = {
      tags: [
        {
          browsePath: "plant/flow-001/flow",
          nodeId: "ns=2;s=plant/flow-001/flow",
        },
      ],
    };

    const manifest = buildManifest({
      graph: { assets: new Map([["flow-001", node]]) },
      availableAdapters: [],
      adapterIntrospection: new Map([["opcua", opcuaData]]),
    });

    const tag = manifest.tags.find((s) => s.member === "flow");
    expect(tag).toBeDefined();
    expect(tag?.protocols["opcua"]).toBeDefined();
    expect(tag?.protocols["opcua"]?.["nodeId"]).toBe("ns=2;s=plant/flow-001/flow");
  });

  test("joins MQTT introspection data", () => {
    const memberDefs = new Map<string, MemberDefinition>([
      [
        "temperature",
        { kind: "variable", dataType: "Double", access: "read", unit: "degC", euRange: undefined },
      ],
    ]);

    const node = mockNode(
      "sensor-001",
      ["factory", "sensor-001"],
      "temperature-sensor",
      memberDefs,
    );

    const mqttData: Record<string, unknown> = {
      tags: [
        {
          topic: "factory/sensor-001/temperature",
        },
      ],
    };

    const manifest = buildManifest({
      graph: { assets: new Map([["sensor-001", node]]) },
      availableAdapters: [],
      adapterIntrospection: new Map([["mqtt", mqttData]]),
    });

    const tag = manifest.tags.find((s) => s.member === "temperature");
    expect(tag).toBeDefined();
    expect(tag?.protocols["mqtt"]).toBeDefined();
    expect(tag?.protocols["mqtt"]?.["topic"]).toBe("factory/sensor-001/temperature");
  });

  test("joins Modbus introspection data", () => {
    const memberDefs = new Map<string, MemberDefinition>([
      [
        "speed",
        { kind: "variable", dataType: "Double", access: "read", unit: "rpm", euRange: [0, 3600] },
      ],
    ]);

    const node = mockNode("motor-001", ["line", "motor-001"], "ac-motor", memberDefs);

    const modbusData: Record<string, unknown> = {
      registers: [
        {
          asset: "motor-001",
          member: "speed",
          address: 100,
          count: 2,
          type: "holding",
          access: "read",
        },
      ],
    };

    const manifest = buildManifest({
      graph: { assets: new Map([["motor-001", node]]) },
      availableAdapters: [],
      adapterIntrospection: new Map([["modbus", modbusData]]),
    });

    const tag = manifest.tags.find((s) => s.member === "speed");
    expect(tag).toBeDefined();
    expect(tag?.protocols["modbus"]).toBeDefined();
    expect(tag?.protocols["modbus"]?.["address"]).toBe(100);
    expect(tag?.protocols["modbus"]?.["count"]).toBe(2);
    expect(tag?.protocols["modbus"]?.["registerType"]).toBe("holding");
    expect(tag?.protocols["modbus"]?.["access"]).toBe("read");
  });

  test("includes template name when provided", () => {
    const manifest = buildManifest({
      graph: { assets: new Map() },
      availableAdapters: [],
      adapterIntrospection: new Map(),
      templateName: "brewery-plant",
    });

    expect(manifest.template).toBe("brewery-plant");
  });

  test("omits template name when not provided", () => {
    const manifest = buildManifest({
      graph: { assets: new Map() },
      availableAdapters: [],
      adapterIntrospection: new Map(),
    });

    expect("template" in manifest).toBe(false);
  });

  test("protocol summary includes all adapters with ports", () => {
    const adapters: AvailableAdapter[] = [
      makeAdapter("opcua", true, 4840),
      makeAdapter("mqtt", true, 1883),
      makeAdapter("modbus", false, 1502),
    ];

    const manifest = buildManifest({
      graph: { assets: new Map() },
      availableAdapters: adapters,
      adapterIntrospection: new Map(),
    });

    expect(manifest.protocols["opcua"]).toEqual({ enabled: true, port: 4840 });
    expect(manifest.protocols["mqtt"]).toEqual({ enabled: true, port: 1883 });
    expect(manifest.protocols["modbus"]).toEqual({ enabled: false, port: 1502 });
  });

  test("enabledProtocols lists only enabled adapters", () => {
    const adapters: AvailableAdapter[] = [
      makeAdapter("opcua", true, 4840),
      makeAdapter("mqtt", false, 1883),
      makeAdapter("modbus", true, 1502),
    ];

    const manifest = buildManifest({
      graph: { assets: new Map() },
      availableAdapters: adapters,
      adapterIntrospection: new Map(),
    });

    expect(manifest.summary.enabledProtocols).toContain("opcua");
    expect(manifest.summary.enabledProtocols).toContain("modbus");
    expect(manifest.summary.enabledProtocols).not.toContain("mqtt");
    expect(manifest.summary.enabledProtocols).toHaveLength(2);
  });
});

test("S7 manifest joins DB addresses by asset and member", () => {
  const memberDefs = new Map<string, MemberDefinition>([
    [
      "speed",
      { kind: "variable", dataType: "Double", access: "read", unit: "rpm", euRange: [0, 3600] },
    ],
  ]);
  const node = mockNode("motor-001", ["line", "motor-001"], "ac-motor", memberDefs);
  const manifest = buildManifest({
    graph: { assets: new Map([["motor-001", node]]) },
    availableAdapters: [],
    adapterIntrospection: new Map([
      [
        "s7",
        {
          dataBlocks: [
            {
              dbNumber: 7,
              assetId: "motor-001",
              members: [
                {
                  memberName: "speed",
                  dataType: "LREAL",
                  byteOffset: 8,
                  byteLength: 8,
                  address: "DB7.DBB8",
                  access: "read",
                },
              ],
            },
          ],
        },
      ],
    ]),
  });
  expect(manifest.tags.find((tag) => tag.member === "speed")?.protocols["s7"]).toEqual({
    dbNumber: 7,
    byteOffset: 8,
    byteLength: 8,
    address: "DB7.DBB8",
    dataType: "LREAL",
    access: "read",
  });
});
