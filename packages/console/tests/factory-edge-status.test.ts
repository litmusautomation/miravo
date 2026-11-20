import { describe, expect, test } from "bun:test";
import {
  addDeployedCells,
  countEdgeCells,
  deriveEdgeCells,
  edgeCellKey,
} from "../src/lib/factory-edge-status";
import type { IntegrationOperationRecord } from "../src/lib/integration-api";
import type { IntegrationSubject } from "../src/lib/integration-apply-requests";

const WATER: IntegrationSubject = { kind: "template", templateId: "water-treatment" };

function op(
  over: Partial<IntegrationOperationRecord> & Pick<IntegrationOperationRecord, "operationType">,
): IntegrationOperationRecord {
  return {
    schemaVersion: 1,
    operationId: `op-${Math.random()}`,
    status: "success",
    factoryName: "plant-a",
    templateId: "water-treatment",
    targetId: "t1",
    targetLabel: "edge-lab",
    hostname: "edge.local",
    scope: ["devices"],
    startedAt: 1,
    completedAt: 2,
    ...over,
  } as IntegrationOperationRecord;
}

describe("deriveEdgeCells", () => {
  test("apply then cleanup ends as none", () => {
    const cells = deriveEdgeCells([
      op({ operationType: "cleanup", completedAt: 9 }),
      op({ operationType: "apply" }),
    ]);
    expect(cells.get(edgeCellKey(WATER, "t1"))).toMatchObject({ status: "none", completedAt: 9 });
  });

  test("a failed apply after an applied one shows failed", () => {
    const cells = deriveEdgeCells([
      op({ operationType: "apply", status: "failed", completedAt: 9 }),
      op({ operationType: "apply" }),
    ]);
    expect(cells.get(edgeCellKey(WATER, "t1"))).toMatchObject({ status: "failed", completedAt: 9 });
  });

  test("a noop apply counts as applied", () => {
    const cells = deriveEdgeCells([op({ operationType: "apply", status: "noop" })]);
    expect(cells.get(edgeCellKey(WATER, "t1"))?.status).toBe("applied");
  });

  test("a partial cleanup is failed, not removed", () => {
    const cells = deriveEdgeCells([op({ operationType: "cleanup", status: "partial" })]);
    expect(cells.get(edgeCellKey(WATER, "t1"))?.status).toBe("failed");
  });

  test("an apply under an earlier factory name still counts: the instance owns it", () => {
    const cells = deriveEdgeCells([op({ operationType: "apply", factoryName: "plant-b" })]);
    expect(cells.get(edgeCellKey(WATER, "t1"))?.status).toBe("applied");
  });

  test("targets and asset subjects are tracked separately", () => {
    const cells = deriveEdgeCells([
      op({ operationType: "apply", targetId: "t2", targetLabel: "edge-2" }),
      op({ operationType: "apply", templateId: undefined, assetId: "pump-001" }),
    ]);
    const pump: IntegrationSubject = { kind: "asset", assetId: "pump-001", protocol: "modbus" };
    expect(cells.get(edgeCellKey(WATER, "t2"))?.status).toBe("applied");
    expect(cells.get(edgeCellKey(WATER, "t1"))).toBeUndefined();
    expect(cells.get(edgeCellKey(pump, "t1"))?.status).toBe("applied");
  });

  test("a failed apply carries the recorded error", () => {
    const cells = deriveEdgeCells([
      op({ operationType: "apply", status: "failed", error: "Target unreachable" }),
    ]);
    expect(cells.get(edgeCellKey(WATER, "t1"))).toMatchObject({
      status: "failed",
      error: "Target unreachable",
    });
  });
});

describe("countEdgeCells", () => {
  const cells = deriveEdgeCells([
    op({ operationType: "apply", targetId: "t2", targetLabel: "plant-2" }),
    op({ operationType: "apply", templateId: undefined, assetId: "pump-001", status: "failed" }),
    op({ operationType: "cleanup", templateId: "boiler", targetId: "t2" }),
    op({ operationType: "apply", templateId: "boiler", targetId: "t2" }),
    op({ operationType: "apply" }),
  ]);

  test("counts applied and failed across every target", () => {
    expect(countEdgeCells(cells)).toEqual({ applied: 2, failed: 1 });
  });

  test("counts one target only, ignoring cleaned-up subjects", () => {
    expect(countEdgeCells(cells, "t1")).toEqual({ applied: 1, failed: 1 });
    expect(countEdgeCells(cells, "t2")).toEqual({ applied: 1, failed: 0 });
    expect(countEdgeCells(cells, "missing")).toEqual({ applied: 0, failed: 0 });
  });
});

describe("addDeployedCells", () => {
  const targets = [{ id: "t1", label: "edge-lab" }];
  const pump: IntegrationSubject = { kind: "asset", assetId: "pump-001", protocol: "modbus" };
  const onEdge = { targetId: "t1", templateIds: ["water-treatment"], assetIds: ["pump-001"] };

  test("what Litmus Edge holds counts as applied without an apply record", () => {
    const cells = addDeployedCells(deriveEdgeCells([]), [onEdge], targets);

    expect(cells.get(edgeCellKey(WATER, "t1"))).toEqual({
      status: "applied",
      operationType: "apply",
      targetId: "t1",
      targetLabel: "edge-lab",
    });
    expect(cells.get(edgeCellKey(pump, "t1"))?.status).toBe("applied");
    expect(countEdgeCells(cells, "t1")).toEqual({ applied: 2, failed: 0 });
  });

  test("a cleaned-up subject that is back on the Edge is applied again", () => {
    const logged = deriveEdgeCells([
      op({ operationType: "cleanup", completedAt: 9 }),
      op({ operationType: "apply" }),
    ]);
    expect(addDeployedCells(logged, [onEdge], targets).get(edgeCellKey(WATER, "t1"))?.status).toBe(
      "applied",
    );
  });

  test("logged applies keep their time and logged failures stay visible", () => {
    const logged = deriveEdgeCells([
      op({ operationType: "apply", templateId: undefined, assetId: "pump-001", status: "failed" }),
      op({ operationType: "apply", completedAt: 7 }),
    ]);
    const cells = addDeployedCells(logged, [onEdge], targets);

    expect(cells.get(edgeCellKey(WATER, "t1"))).toMatchObject({
      status: "applied",
      completedAt: 7,
    });
    expect(cells.get(edgeCellKey(pump, "t1"))?.status).toBe("failed");
  });
});
