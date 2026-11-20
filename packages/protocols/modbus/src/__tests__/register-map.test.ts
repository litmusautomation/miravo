import { describe, expect, test } from "bun:test";
import type {
  AssetGraphSnapshot,
  MemberDefinition,
  MemberValue,
  ProtocolName,
} from "@miravo/shared";
import { buildRegisterMap, graphChanged } from "../register-map.ts";

function makeMemberDef(
  dataType: MemberDefinition["dataType"],
  overrides?: Partial<MemberDefinition>,
): MemberDefinition {
  return {
    kind: "variable",
    dataType,
    access: "read",
    unit: undefined,
    euRange: undefined,
    ...overrides,
  };
}

function makeMemberValue(value: number | string | boolean): MemberValue {
  return { value, timestamp: 1, quality: "good" };
}

function makeSnapshot(
  assetInputs: Array<{
    id: string;
    protocolScope?: readonly ProtocolName[];
    members: Array<{
      name: string;
      dataType: MemberDefinition["dataType"];
      access?: MemberDefinition["access"];
      value?: number | string | boolean;
    }>;
  }>,
): AssetGraphSnapshot {
  const assets = new Map<
    string,
    AssetGraphSnapshot["assets"] extends ReadonlyMap<string, infer V> ? V : never
  >();
  for (const inst of assetInputs) {
    const memberDefs = new Map<string, MemberDefinition>();
    const members = new Map<string, MemberValue>();
    for (const m of inst.members) {
      memberDefs.set(
        m.name,
        makeMemberDef(m.dataType, m.access ? { access: m.access } : undefined),
      );
      members.set(m.name, makeMemberValue(m.value ?? 0));
    }
    assets.set(inst.id, {
      id: inst.id,
      assetType: "test-model",
      modelNamespace: undefined,
      displayName: inst.id,
      browsePath: ["test", inst.id],
      protocolScope: inst.protocolScope,
      memberDefs,
      methodDefs: new Map(),
      members,
      parameters: {},
      operatingHours: 0,
      lifecycleStage: "normal",
      activeFaults: new Set(),
    });
  }
  return { assets };
}

describe("buildRegisterMap", () => {
  test("empty graph yields empty map", () => {
    const map = buildRegisterMap({ assets: new Map() });
    expect(map.entries).toHaveLength(0);
    expect(map.totalRegisters).toBe(0);
    expect(map.assetIds.size).toBe(0);
    expect(map.skippedMembers).toHaveLength(0);
  });

  test("single Float sensor uses 2 registers in a 16-register block", () => {
    const graph = makeSnapshot([
      { id: "pump-001", members: [{ name: "pressure", dataType: "Float" }] },
    ]);
    const map = buildRegisterMap(graph);
    expect(map.entries).toHaveLength(1);
    expect(map.totalRegisters).toBe(16);

    const entry = map.entries[0];
    expect(entry).toBeDefined();
    expect(entry?.assetId).toBe("pump-001");
    expect(entry?.memberName).toBe("pressure");
    expect(entry?.encoding).toBe("float32");
    expect(entry?.registerAddress).toBe(0);
    expect(entry?.registerCount).toBe(2);
    expect(entry?.byteOffset).toBe(0);
  });

  test("single Boolean sensor uses 1 register in a 16-register block", () => {
    const graph = makeSnapshot([
      { id: "valve-001", members: [{ name: "open", dataType: "Boolean" }] },
    ]);
    const map = buildRegisterMap(graph);
    expect(map.entries).toHaveLength(1);
    expect(map.totalRegisters).toBe(16);
    expect(map.entries[0]?.registerCount).toBe(1);
  });

  test("assets follow insertion order rather than alphabetical IDs", () => {
    const graph = makeSnapshot([
      { id: "tank-001", members: [{ name: "level", dataType: "Float" }] },
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] },
    ]);
    const map = buildRegisterMap(graph);
    expect(map.entries[0]?.assetId).toBe("tank-001");
    expect(map.entries[0]?.registerAddress).toBe(0);
    expect(map.entries[1]?.assetId).toBe("pump-001");
    expect(map.entries[1]?.registerAddress).toBe(16);
  });

  test("members within an asset follow declaration order", () => {
    const graph = makeSnapshot([
      {
        id: "pump-001",
        members: [
          { name: "rpm", dataType: "Float" },
          { name: "flow", dataType: "Float" },
          { name: "pressure", dataType: "Float" },
        ],
      },
    ]);
    const map = buildRegisterMap(graph);
    expect(map.entries.map((e) => [e.memberName, e.registerAddress])).toEqual([
      ["rpm", 0],
      ["flow", 2],
      ["pressure", 4],
    ]);
  });

  test("assets occupy separate 16-register aligned blocks", () => {
    const graph = makeSnapshot([
      {
        id: "pump-001",
        members: [
          { name: "flow", dataType: "Float" },
          { name: "pressure", dataType: "Float" },
        ],
      },
      {
        id: "tank-001",
        members: [{ name: "level", dataType: "Float" }],
      },
    ]);
    const map = buildRegisterMap(graph);

    expect(map.entries[0]?.registerAddress).toBe(0);
    expect(map.entries[1]?.registerAddress).toBe(2);
    expect(map.entries[2]?.registerAddress).toBe(16);
    expect(map.totalRegisters).toBe(32);
  });

  test("mixed types allocate correct register counts", () => {
    const graph = makeSnapshot([
      {
        id: "device-001",
        members: [
          { name: "active", dataType: "Boolean" },
          { name: "count", dataType: "UInt16" },
          { name: "temperature", dataType: "Double" },
        ],
      },
    ]);
    const map = buildRegisterMap(graph);

    expect(map.entries[0]?.memberName).toBe("active");
    expect(map.entries[0]?.registerCount).toBe(1);
    expect(map.entries[0]?.registerAddress).toBe(0);

    expect(map.entries[1]?.memberName).toBe("count");
    expect(map.entries[1]?.registerCount).toBe(1);
    expect(map.entries[1]?.registerAddress).toBe(1);

    expect(map.entries[2]?.memberName).toBe("temperature");
    expect(map.entries[2]?.registerCount).toBe(2);
    expect(map.entries[2]?.registerAddress).toBe(2);

    expect(map.totalRegisters).toBe(16);
  });

  test("String members are skipped and tracked", () => {
    const graph = makeSnapshot([
      {
        id: "pump-001",
        members: [
          { name: "label", dataType: "String" },
          { name: "rpm", dataType: "Float" },
        ],
      },
    ]);
    const map = buildRegisterMap(graph);

    expect(map.entries).toHaveLength(1);
    expect(map.entries[0]?.memberName).toBe("rpm");
    expect(map.skippedMembers).toHaveLength(1);
    expect(map.skippedMembers[0]?.memberName).toBe("label");
    expect(map.skippedMembers[0]?.reason).toContain("String");
  });

  test("reverse map (byAddress) contains start addresses only", () => {
    const graph = makeSnapshot([
      {
        id: "pump-001",
        members: [
          { name: "active", dataType: "Boolean" },
          { name: "rpm", dataType: "Float" },
        ],
      },
    ]);
    const map = buildRegisterMap(graph);

    expect(map.byAddress.has(0)).toBe(true);
    expect(map.byAddress.get(0)?.memberName).toBe("active");
    expect(map.byAddress.has(1)).toBe(true);
    expect(map.byAddress.get(1)?.memberName).toBe("rpm");
    expect(map.byAddress.has(2)).toBe(false);
  });

  test("assetIds tracks all mapped asset IDs", () => {
    const graph = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] },
      { id: "tank-001", members: [{ name: "level", dataType: "Float" }] },
    ]);
    const map = buildRegisterMap(graph);
    expect(map.assetIds).toEqual(new Set(["pump-001", "tank-001"]));
  });

  test("skips assets outside Modbus protocol scope", () => {
    const graph = makeSnapshot([
      {
        id: "modbus-001",
        protocolScope: ["modbus"],
        members: [{ name: "flow", dataType: "Double" }],
      },
      {
        id: "mqtt-001",
        protocolScope: ["mqtt"],
        members: [{ name: "flow", dataType: "Double" }],
      },
    ]);

    const map = buildRegisterMap(graph);

    expect(map.entries.map((entry) => entry.assetId)).toEqual(["modbus-001"]);
    expect(map.assetIds).toEqual(new Set(["modbus-001"]));
    expect(map.totalRegisters).toBe(16);
    expect(map.truncated).toBe(false);
  });

  test("asset with only String members still tracked in assetIds", () => {
    const graph = makeSnapshot([
      { id: "pump-001", members: [{ name: "label", dataType: "String" }] },
    ]);
    const map = buildRegisterMap(graph);
    expect(map.assetIds.has("pump-001")).toBe(true);
    expect(map.entries).toHaveLength(0);
    expect(map.totalRegisters).toBe(0);
  });

  test("truncated flag set when register space is exhausted", () => {
    // Each Float sensor uses 2 registers. 65536 / 2 = 32768 sensors max.
    // Create enough assets to exceed the limit.
    const assets: Array<{
      id: string;
      members: Array<{ name: string; dataType: "Float"; value: number }>;
    }> = [];
    // 1000 assets × 40 Float sensors = 40000 sensors × 2 regs = 80000 registers > 65536
    for (let i = 0; i < 1000; i++) {
      const members: Array<{ name: string; dataType: "Float"; value: number }> = [];
      for (let j = 0; j < 40; j++) {
        members.push({ name: `sensor_${String(j).padStart(3, "0")}`, dataType: "Float", value: 0 });
      }
      assets.push({ id: `device-${String(i).padStart(4, "0")}`, members });
    }

    const graph = makeSnapshot(assets);
    const map = buildRegisterMap(graph);

    expect(map.truncated).toBe(true);
    expect(map.totalRegisters).toBeLessThanOrEqual(65536);
    expect(map.assetIds.size).toBe(1000);
    expect(map.entries.length).toBeLessThan(40000);
    const lastEntry = map.entries[map.entries.length - 1];
    if (lastEntry) {
      expect(lastEntry.byteOffset + lastEntry.registerCount * 2).toBeLessThanOrEqual(65536 * 2);
    }
  });

  test("blocks round up beyond 16 registers without moving the next asset", () => {
    const map = buildRegisterMap(
      makeSnapshot([
        {
          id: "large",
          members: Array.from({ length: 9 }, (_, i) => ({ name: `m${i}`, dataType: "Float" })),
        },
        { id: "small", members: [{ name: "value", dataType: "UInt16" }] },
      ]),
    );
    expect(map.entries[8]?.registerAddress).toBe(16);
    expect(map.entries[9]?.registerAddress).toBe(32);
    expect(map.totalRegisters).toBe(48);
  });

  test("allocation retains blocks on addition, leaves removal gaps, and appends re-added IDs", () => {
    const tank = { id: "tank", members: [{ name: "level", dataType: "Float" as const }] };
    const pump = { id: "pump", members: [{ name: "rpm", dataType: "Float" as const }] };
    const added = { id: "aaa", members: [{ name: "on", dataType: "Boolean" as const }] };
    const first = buildRegisterMap(makeSnapshot([tank, pump]));
    const second = buildRegisterMap(makeSnapshot([tank, pump, added]), first.allocation);
    expect(second.entries.map((e) => e.registerAddress)).toEqual([0, 16, 32]);
    const removed = buildRegisterMap(makeSnapshot([pump, added]), second.allocation);
    expect(removed.entries.map((e) => e.registerAddress)).toEqual([16, 32]);
    expect(removed.byAddress.has(0)).toBe(false);
    const readded = buildRegisterMap(makeSnapshot([pump, added, tank]), removed.allocation);
    expect(readded.entries.map((e) => e.registerAddress)).toEqual([16, 32, 48]);
    expect(readded.totalRegisters).toBe(64);
    const empty = buildRegisterMap({ assets: new Map() }, readded.allocation);
    const afterEmpty = buildRegisterMap(makeSnapshot([tank]), empty.allocation);
    expect(afterEmpty.entries[0]?.registerAddress).toBe(64);
    expect(first.allocation.nextAddress).toBe(32);
    expect(
      buildRegisterMap(makeSnapshot([tank, pump])).entries.map((e) => e.registerAddress),
    ).toEqual([0, 16]);
  });
});

describe("graphChanged", () => {
  test("returns false for identical asset sets", () => {
    const graph = makeSnapshot([{ id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] }]);
    const map = buildRegisterMap(graph);
    expect(graphChanged(graph, map)).toBe(false);
  });

  test("returns true when asset is added", () => {
    const graph1 = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] },
    ]);
    const map = buildRegisterMap(graph1);

    const graph2 = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] },
      { id: "tank-001", members: [{ name: "level", dataType: "Float" }] },
    ]);
    expect(graphChanged(graph2, map)).toBe(true);
  });

  test("returns true when asset is removed", () => {
    const graph1 = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] },
      { id: "tank-001", members: [{ name: "level", dataType: "Float" }] },
    ]);
    const map = buildRegisterMap(graph1);

    const graph2 = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] },
    ]);
    expect(graphChanged(graph2, map)).toBe(true);
  });

  test("returns true for empty map vs non-empty graph", () => {
    const graph = makeSnapshot([{ id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] }]);
    const emptyMap = buildRegisterMap({ assets: new Map() });
    expect(graphChanged(graph, emptyMap)).toBe(true);
  });

  test("returns true when a same-count member is renamed", () => {
    const graph1 = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float" }] },
    ]);
    const map = buildRegisterMap(graph1);

    const graph2 = makeSnapshot([
      { id: "pump-001", members: [{ name: "speed", dataType: "Float" }] },
    ]);
    expect(graphChanged(graph2, map)).toBe(true);
  });

  test("returns true when same-count member type or access changes", () => {
    const graph1 = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float", access: "read" }] },
    ]);
    const map = buildRegisterMap(graph1);

    const typeChanged = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "UInt16", access: "read" }] },
    ]);
    const accessChanged = makeSnapshot([
      { id: "pump-001", members: [{ name: "rpm", dataType: "Float", access: "readwrite" }] },
    ]);

    expect(graphChanged(typeChanged, map)).toBe(true);
    expect(graphChanged(accessChanged, map)).toBe(true);
  });
});
