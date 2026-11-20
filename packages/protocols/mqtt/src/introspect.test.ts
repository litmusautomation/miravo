import { describe, expect, test } from "bun:test";
import type {
  AssetGraphSnapshot,
  AssetNodeSnapshot,
  MemberDefinition,
  MethodDefinition,
} from "@miravo/shared";
import { MQTTAdapter } from "./adapter.ts";

function mockNode(
  id: string,
  browsePath: string[],
  model: string,
  memberDefs: Map<string, MemberDefinition>,
  protocolScope?: AssetNodeSnapshot["protocolScope"],
): AssetNodeSnapshot {
  const members = new Map<
    string,
    { value: number | string | boolean; timestamp: number; quality: "good" | "bad" | "uncertain" }
  >();
  for (const [name] of memberDefs) {
    members.set(name, { value: 0, timestamp: 1, quality: "good" });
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
    ...(protocolScope !== undefined ? { protocolScope } : {}),
  };
}

describe("MQTTAdapter.introspect()", () => {
  test("returns empty tags when no graph has been received", () => {
    const adapter = new MQTTAdapter();
    const result = adapter.introspect();
    expect(result).toEqual({ tags: [] });
  });

  test("returns tag map from last graph after onTick", async () => {
    const adapter = new MQTTAdapter();

    const port = 0;
    await adapter.start({
      name: "mqtt",
      enabled: true,
      embedded: true,
      host: "127.0.0.1",
      port,
      retain: false,
      factoryName: "test-introspect",
    });

    try {
      const defs = new Map<string, MemberDefinition>([
        [
          "pressure",
          {
            kind: "variable",
            dataType: "Double",
            access: "read",
            unit: "bar",
            euRange: [0, 100] as const,
          },
        ],
        [
          "temperature",
          {
            kind: "variable",
            dataType: "Float",
            access: "readwrite",
            unit: "degC",
            euRange: [0, 500] as const,
          },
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

      const node = mockNode("pump-001", ["factory", "line-1", "pump-001"], "pump", defs);
      const graph: AssetGraphSnapshot = { assets: new Map([["pump-001", node]]) };

      await adapter.onTick(graph);

      const result = adapter.introspect();
      const tags = result["tags"] as Array<Record<string, unknown>>;

      expect(tags).toHaveLength(3);

      const pressure = tags.find((s) => s["memberName"] === "pressure");
      expect(pressure).toBeDefined();
      expect(pressure?.["topic"]).toBe("factory/line-1/pump-001/pressure");
      expect(pressure?.["assetId"]).toBe("pump-001");
      expect(pressure?.["dataType"]).toBe("Double");
      expect(pressure?.["access"]).toBe("read");
      expect(pressure?.["unit"]).toBe("bar");

      const temperature = tags.find((s) => s["memberName"] === "temperature");
      expect(temperature).toBeDefined();
      expect(temperature?.["topic"]).toBe("factory/line-1/pump-001/temperature");
      expect(temperature?.["access"]).toBe("readwrite");

      const serial = tags.find((s) => s["memberName"] === "serial");
      expect(serial?.["topic"]).toBe("factory/line-1/pump-001/serial");
    } finally {
      await adapter.stop();
    }
  });

  test("omits assets whose protocol_scope excludes mqtt", async () => {
    const adapter = new MQTTAdapter();
    await adapter.start({
      name: "mqtt",
      enabled: true,
      embedded: true,
      host: "127.0.0.1",
      port: 0,
      retain: false,
      factoryName: "test-introspect-scope",
    });

    try {
      const defs = new Map<string, MemberDefinition>([
        [
          "speed",
          {
            kind: "variable",
            dataType: "Double",
            access: "read",
            unit: undefined,
            euRange: undefined,
          },
        ],
      ]);
      const graph: AssetGraphSnapshot = {
        assets: new Map([
          ["a-001", mockNode("a-001", ["f", "a-001"], "m", defs)],
          ["b-001", mockNode("b-001", ["f", "b-001"], "m", defs, ["mqtt", "opcua"])],
          ["c-001", mockNode("c-001", ["f", "c-001"], "m", defs, ["opcua"])],
        ]),
      };

      await adapter.onTick(graph);

      const tags = adapter.introspect()["tags"] as Array<Record<string, unknown>>;
      expect(tags.map((t) => t["topic"]).sort()).toEqual(["f/a-001/speed", "f/b-001/speed"]);
    } finally {
      await adapter.stop();
    }
  });
});
