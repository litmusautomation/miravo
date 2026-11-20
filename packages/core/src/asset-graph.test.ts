import { describe, expect, test } from "bun:test";
import type { MemberDefinition } from "@miravo/shared";
import type { AssetNode, MemberValue } from "./asset-graph.ts";
import { AssetGraph } from "./asset-graph.ts";

function createTestNode(overrides?: Partial<AssetNode>): AssetNode {
  const memberDefs = new Map<string, MemberDefinition>([
    [
      "temperature",
      { kind: "variable", dataType: "Double", access: "read", unit: "degC", euRange: [0, 100] },
    ],
    [
      "serial",
      { kind: "property", dataType: "String", access: "read", unit: undefined, euRange: undefined },
    ],
  ]);

  return {
    id: overrides?.id ?? "motor-001",
    assetType: overrides?.assetType ?? "ac-induction-motor",
    modelNamespace: overrides?.modelNamespace ?? "urn:miravo:model:motor",
    displayName: overrides?.displayName ?? "Motor 001",
    browsePath: overrides?.browsePath ?? ["enterprise", "site", "area", "line", "motor-001"],
    display: overrides?.display ?? { headline: [] },
    memberDefs: overrides?.memberDefs ?? memberDefs,
    methodDefs: overrides?.methodDefs ?? new Map(),
    members:
      overrides?.members ??
      new Map<string, MemberValue>([
        ["temperature", { value: 25.5, timestamp: 1.0, quality: "good" }],
        ["serial", { value: "SN-001", timestamp: 0, quality: "good" }],
      ]),
    parameters: overrides?.parameters ?? { rated_rpm: 1750 },
    operatingHours: overrides?.operatingHours ?? 0,
    lifecycleStage: overrides?.lifecycleStage ?? "healthy",
    activeFaults: overrides?.activeFaults ?? new Set(),
    previousMembers: overrides?.previousMembers ?? new Map(),
    previousProcessValues: overrides?.previousProcessValues ?? new Map(),
  };
}

describe("AssetGraph", () => {
  test("add node and retrieve it", () => {
    const graph = new AssetGraph();
    const node = createTestNode();
    graph.addNode(node);

    expect(graph.size).toBe(1);
    expect(graph.hasNode("motor-001")).toBe(true);

    const retrieved = graph.getNode("motor-001");
    expect(retrieved).toBe(node);
    expect(retrieved?.assetType).toBe("ac-induction-motor");
    expect(retrieved?.displayName).toBe("Motor 001");
  });

  test("snapshot returns immutable copy (mutations don't leak)", () => {
    const graph = new AssetGraph();
    const node = createTestNode();
    graph.addNode(node);

    const snap = graph.snapshot();

    node.members.set("temperature", { value: 99.9, timestamp: 2.0, quality: "good" });
    node.operatingHours = 100;
    node.activeFaults.add("overtemp");

    const snappedNode = snap.assets.get("motor-001");
    expect(snappedNode).toBeDefined();
    expect(snappedNode?.members.get("temperature")?.value).toBe(25.5);
    expect(snappedNode?.operatingHours).toBe(0);
    expect(snappedNode?.activeFaults.size).toBe(0);
  });

  test("remove node", () => {
    const graph = new AssetGraph();
    graph.addNode(createTestNode({ id: "a" }));
    graph.addNode(createTestNode({ id: "b" }));
    expect(graph.size).toBe(2);

    const removed = graph.removeNode("a");
    expect(removed).toBe(true);
    expect(graph.size).toBe(1);
    expect(graph.hasNode("a")).toBe(false);
    expect(graph.hasNode("b")).toBe(true);
  });

  test("remove nonexistent node returns false", () => {
    const graph = new AssetGraph();
    expect(graph.removeNode("nonexistent")).toBe(false);
  });

  test("add duplicate ID throws", () => {
    const graph = new AssetGraph();
    graph.addNode(createTestNode({ id: "dup" }));
    expect(() => graph.addNode(createTestNode({ id: "dup" }))).toThrow(/already exists/);
  });

  test("snapshot parameters remain stable when the live parameter object is replaced", () => {
    const graph = new AssetGraph();
    const node = createTestNode();
    graph.addNode(node);

    const snap = graph.snapshot();
    const snappedNode = snap.assets.get("motor-001");
    expect(snappedNode?.parameters).toBeDefined();
    node.parameters = { ...node.parameters, rated_rpm: 3600 };
    expect(snappedNode?.parameters["rated_rpm"]).toBe(1750);
  });

  test("previousMembers is not in snapshot", () => {
    const graph = new AssetGraph();
    const node = createTestNode();
    node.previousMembers.set("temperature", 20);
    graph.addNode(node);

    const snap = graph.snapshot();
    const snappedNode = snap.assets.get("motor-001");
    expect(snappedNode).toBeDefined();
    if (snappedNode) {
      expect("previousMembers" in snappedNode).toBe(false);
    }
  });

  test("memberDefs are preserved in snapshot", () => {
    const graph = new AssetGraph();
    graph.addNode(createTestNode());

    const snap = graph.snapshot();
    const snappedNode = snap.assets.get("motor-001");
    expect(snappedNode?.memberDefs.size).toBe(2);
    expect(snappedNode?.memberDefs.get("temperature")?.dataType).toBe("Double");
    expect(snappedNode?.memberDefs.get("serial")?.kind).toBe("property");
  });

  test("snapshot shares parameter object reference (COW optimization)", () => {
    const graph = new AssetGraph();
    const node = createTestNode({ parameters: { rated_rpm: 1750, voltage: 480 } });
    graph.addNode(node);

    const snap = graph.snapshot();
    const snappedNode = snap.assets.get("motor-001");

    expect(snappedNode?.parameters).toBe(node.parameters);

    const oldParams = node.parameters;
    node.parameters = { ...node.parameters, rated_rpm: 3600 };

    expect(snappedNode?.parameters).toBe(oldParams);
    expect(snappedNode?.parameters["rated_rpm"]).toBe(1750);
    expect(node.parameters["rated_rpm"]).toBe(3600);
  });
});
