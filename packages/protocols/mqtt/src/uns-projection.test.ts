import { describe, expect, test } from "bun:test";
import type {
  AssetGraphSnapshot,
  AssetNodeSnapshot,
  MemberDefinition,
  MemberValue,
  ProtocolName,
} from "@miravo/shared";
import { UNSProjection } from "./uns-projection.ts";

function makeNode(overrides: {
  readonly id: string;
  readonly browsePath: readonly string[];
  readonly members: ReadonlyMap<string, Readonly<MemberValue>>;
  readonly memberDefs: ReadonlyMap<string, MemberDefinition>;
  readonly assetType?: string;
  readonly protocolScope?: readonly ProtocolName[];
}): AssetNodeSnapshot {
  return {
    id: overrides.id,
    assetType: overrides.assetType ?? "test-asset",
    modelNamespace: undefined,
    displayName: overrides.id,
    browsePath: overrides.browsePath,
    protocolScope: overrides.protocolScope,
    memberDefs: overrides.memberDefs,
    methodDefs: new Map(),
    members: overrides.members,
    parameters: {},
    operatingHours: 0,
    lifecycleStage: "running",
    activeFaults: new Set(),
  };
}

function makeGraph(nodes: readonly AssetNodeSnapshot[]): AssetGraphSnapshot {
  const assets = new Map<string, AssetNodeSnapshot>();
  for (const node of nodes) {
    assets.set(node.id, node);
  }
  return { assets };
}

function variableDef(unit?: string, euRange?: readonly [number, number]): MemberDefinition {
  return {
    kind: "variable",
    dataType: "Double",
    access: "read",
    unit: unit ?? undefined,
    euRange: euRange ?? undefined,
  };
}

function propertyDef(unit?: string): MemberDefinition {
  return {
    kind: "property",
    dataType: "String",
    access: "read",
    unit: unit ?? undefined,
    euRange: undefined,
  };
}

function memberVal(value: number | string | boolean, timestamp = 1): Readonly<MemberValue> {
  return { value, timestamp, quality: "good" };
}

function runProjection(
  node: AssetNodeSnapshot,
  includeProperties: boolean,
  metadataMode: "base" | "full" = "base",
) {
  const projection = new UNSProjection({ includeProperties, metadataMode });
  return projection.project(makeGraph([node]));
}

function nodeSitePump001(
  members: ReadonlyMap<string, Readonly<MemberValue>>,
  memberDefs: ReadonlyMap<string, MemberDefinition>,
): AssetNodeSnapshot {
  return makeNode({ id: "pump-001", browsePath: ["site", "pump-001"], members, memberDefs });
}

function assertSitePump001Result(
  result: ReturnType<typeof runProjection>,
  expectedSize: number,
  hasSerialNumber: boolean,
): void {
  expect(result.size).toBe(expectedSize);
  expect(result.has("site/pump-001/rpm")).toBe(true);
  expect(result.has("site/pump-001/serial_number")).toBe(hasSerialNumber);
}

const nodeRpmOnlyWithSerialDef = nodeSitePump001(
  new Map([["rpm", memberVal(1750)]]),
  new Map([
    ["rpm", variableDef("rpm")],
    ["serial_number", propertyDef()],
  ]),
);

describe("UNSProjection", () => {
  test("default projection produces correct topic paths", () => {
    const node = makeNode({
      id: "pump-001",
      browsePath: ["enterprise", "site", "area", "line", "pump-001"],
      members: new Map([
        ["rpm", memberVal(1750)],
        ["pressure", memberVal(3.5)],
      ]),
      memberDefs: new Map([
        ["rpm", variableDef("rpm")],
        ["pressure", variableDef("bar")],
      ]),
    });

    const projection = new UNSProjection({ includeProperties: false });
    const result = projection.project(makeGraph([node]));

    expect(result.size).toBe(2);
    expect(result.has("enterprise/site/area/line/pump-001/rpm")).toBe(true);
    expect(result.has("enterprise/site/area/line/pump-001/pressure")).toBe(true);
  });

  test("properties excluded by default when node.members only has variables", () => {
    assertSitePump001Result(runProjection(nodeRpmOnlyWithSerialDef, false), 1, false);
  });

  test("includeProperties true includes property values when present in node.members", () => {
    const node = nodeSitePump001(
      new Map([
        ["rpm", memberVal(1750)],
        ["serial_number", memberVal("SN-001")],
      ]),
      new Map([
        ["rpm", variableDef("rpm")],
        ["serial_number", propertyDef()],
      ]),
    );
    assertSitePump001Result(runProjection(node, true), 2, true);
  });

  test("includeProperties true skips properties not present in node.members", () => {
    assertSitePump001Result(runProjection(nodeRpmOnlyWithSerialDef, true), 1, false);
  });

  test("empty graph produces empty map", () => {
    const projection = new UNSProjection({ includeProperties: false });
    const result = projection.project({ assets: new Map() });

    expect(result.size).toBe(0);
  });

  test("multiple nodes produce correctly separated topics", () => {
    const node1 = makeNode({
      id: "pump-001",
      browsePath: ["site", "area", "pump-001"],
      members: new Map([["rpm", memberVal(1750)]]),
      memberDefs: new Map([["rpm", variableDef()]]),
    });
    const node2 = makeNode({
      id: "motor-001",
      browsePath: ["site", "area", "motor-001"],
      members: new Map([["speed", memberVal(3600)]]),
      memberDefs: new Map([["speed", variableDef("rpm")]]),
    });

    const projection = new UNSProjection({ includeProperties: false });
    const result = projection.project(makeGraph([node1, node2]));

    expect(result.size).toBe(2);
    expect(result.has("site/area/pump-001/rpm")).toBe(true);
    expect(result.has("site/area/motor-001/speed")).toBe(true);
  });

  test("skips nodes outside MQTT protocol scope", () => {
    const mqttNode = makeNode({
      id: "mqtt-001",
      browsePath: ["site", "mqtt-001"],
      protocolScope: ["mqtt"],
      members: new Map([["rpm", memberVal(1750)]]),
      memberDefs: new Map([["rpm", variableDef("rpm")]]),
    });
    const modbusNode = makeNode({
      id: "modbus-001",
      browsePath: ["site", "modbus-001"],
      protocolScope: ["modbus"],
      members: new Map([["rpm", memberVal(1800)]]),
      memberDefs: new Map([["rpm", variableDef("rpm")]]),
    });

    const projection = new UNSProjection({ includeProperties: false });
    const result = projection.project(makeGraph([mqttNode, modbusNode]));

    expect(result.size).toBe(1);
    expect(result.has("site/mqtt-001/rpm")).toBe(true);
    expect(result.has("site/modbus-001/rpm")).toBe(false);
  });

  test("projectMember skips nodes outside MQTT protocol scope", () => {
    const projection = new UNSProjection({ includeProperties: false });
    const graph = makeGraph([
      makeNode({
        id: "modbus-001",
        browsePath: ["site", "modbus-001"],
        protocolScope: ["modbus"],
        members: new Map([["rpm", memberVal(1800)]]),
        memberDefs: new Map([["rpm", variableDef("rpm")]]),
      }),
    ]);

    const result = projection.projectMember(graph, "modbus-001", "rpm", 1800, "good");

    expect(result).toBeNull();
  });

  test("UNSValue metadata is populated from node and memberDefs", () => {
    const node = makeNode({
      id: "pump-001",
      assetType: "centrifugal-pump",
      browsePath: ["factory", "pump-001"],
      members: new Map([["pressure", memberVal(4.2, 99)]]),
      memberDefs: new Map([["pressure", variableDef("bar")]]),
    });

    const projection = new UNSProjection({ includeProperties: false });
    const result = projection.project(makeGraph([node]));

    const entry = result.get("factory/pump-001/pressure");
    expect(entry).toBeDefined();
    expect(entry?.value).toBe(4.2);
    expect(entry?.timestamp).toBe(99);
    expect(entry?.quality).toBe("good");
    expect(entry?.metadata?.unit).toBe("bar");
    expect(entry?.metadata?.assetId).toBe("pump-001");
    expect(entry?.metadata?.model).toBe("centrifugal-pump");
  });

  test("members without memberDef still produce metadata with undefined unit and dataType", () => {
    const node = makeNode({
      id: "pump-001",
      browsePath: ["site", "pump-001"],
      members: new Map([["rpm", memberVal(1750)]]),
      memberDefs: new Map(),
    });

    const projection = new UNSProjection({ includeProperties: false });
    const result = projection.project(makeGraph([node]));

    const entry = result.get("site/pump-001/rpm");
    expect(entry).toBeDefined();
    expect(entry?.metadata?.unit).toBeUndefined();
    expect(entry?.metadata?.dataType).toBeUndefined();
    expect(entry?.metadata?.assetId).toBe("pump-001");
  });

  test("base mode includes dataType in metadata", () => {
    const node = makeNode({
      id: "pump-001",
      browsePath: ["site", "pump-001"],
      members: new Map([["rpm", memberVal(1750)]]),
      memberDefs: new Map([["rpm", variableDef("rpm")]]),
    });

    const result = runProjection(node, false, "base");
    const entry = result.get("site/pump-001/rpm");

    expect(entry?.metadata?.dataType).toBe("Double");
  });

  test("base mode omits access, euRange, and kind from metadata", () => {
    const node = makeNode({
      id: "pump-001",
      browsePath: ["site", "pump-001"],
      members: new Map([["rpm", memberVal(1750)]]),
      memberDefs: new Map([["rpm", variableDef("rpm", [0, 3000])]]),
    });

    const result = runProjection(node, false, "base");
    const entry = result.get("site/pump-001/rpm");

    expect(entry?.metadata?.access).toBeUndefined();
    expect(entry?.metadata?.euRange).toBeUndefined();
    expect(entry?.metadata?.kind).toBeUndefined();
  });

  test("full mode includes dataType, access, kind, and euRange in metadata", () => {
    const node = makeNode({
      id: "pump-001",
      assetType: "pump",
      browsePath: ["site", "pump-001"],
      members: new Map([["rpm", memberVal(1750)]]),
      memberDefs: new Map([["rpm", variableDef("rpm", [0, 3000])]]),
    });

    const result = runProjection(node, false, "full");
    const entry = result.get("site/pump-001/rpm");

    expect(entry?.metadata?.dataType).toBe("Double");
    expect(entry?.metadata?.access).toBe("read");
    expect(entry?.metadata?.euRange).toEqual([0, 3000]);
    expect(entry?.metadata?.kind).toBe("variable");
  });

  test("pruneInstance clears cached topics so recreated assets use the new browsePath", () => {
    const projection = new UNSProjection({ includeProperties: false });

    const originalGraph = makeGraph([
      makeNode({
        id: "pump-001",
        browsePath: ["site-a", "pump-001"],
        members: new Map([["rpm", memberVal(1750)]]),
        memberDefs: new Map([["rpm", variableDef("rpm")]]),
      }),
    ]);

    const original = projection.projectMember(originalGraph, "pump-001", "rpm", 1750, "good");
    expect(original?.topic).toBe("site-a/pump-001/rpm");

    projection.pruneAsset("pump-001");

    const recreatedGraph = makeGraph([
      makeNode({
        id: "pump-001",
        browsePath: ["site-b", "line-2", "pump-001"],
        members: new Map([["rpm", memberVal(1800, 2)]]),
        memberDefs: new Map([["rpm", variableDef("rpm")]]),
      }),
    ]);

    const recreated = projection.projectMember(recreatedGraph, "pump-001", "rpm", 1800, "good");
    expect(recreated?.topic).toBe("site-b/line-2/pump-001/rpm");
    expect(recreated?.unsValue.timestamp).toBe(2);
  });

  test("full mode omits euRange when memberDef has no range", () => {
    const node = makeNode({
      id: "pump-001",
      browsePath: ["site", "pump-001"],
      members: new Map([["rpm", memberVal(1750)]]),
      memberDefs: new Map([["rpm", variableDef("rpm")]]),
    });

    const result = runProjection(node, false, "full");
    const entry = result.get("site/pump-001/rpm");

    expect(entry?.metadata?.euRange).toBeUndefined();
    expect(entry?.metadata?.access).toBe("read");
    expect(entry?.metadata?.kind).toBe("variable");
  });

  test("full mode with properties includes kind: property", () => {
    const node = nodeSitePump001(
      new Map([
        ["rpm", memberVal(1750)],
        ["serial_number", memberVal("SN-001")],
      ]),
      new Map([
        ["rpm", variableDef("rpm")],
        ["serial_number", propertyDef()],
      ]),
    );

    const result = runProjection(node, true, "full");
    const propEntry = result.get("site/pump-001/serial_number");

    expect(propEntry?.metadata?.kind).toBe("property");
    expect(propEntry?.metadata?.dataType).toBe("String");
  });
});
