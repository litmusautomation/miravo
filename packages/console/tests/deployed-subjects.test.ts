import { describe, expect, test } from "bun:test";
import { deployedSubjects } from "../src/lib/deployed-subjects";
import type { IntegrationOperationRecord } from "../src/lib/integration-api";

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
    targetLabel: "Edge",
    hostname: "edge.local",
    scope: ["devices"],
    successCount: 1,
    failedCount: 0,
    blockedCount: 0,
    startedAt: 1,
    completedAt: 2,
    durationMs: 1,
    resourceCounts: {
      device: { created: 0, updated: 0, deleted: 0, skipped: 0, failed: 0 },
      model: { created: 0, updated: 0, deleted: 0, skipped: 0, failed: 0 },
      asset: { created: 0, updated: 0, deleted: 0, skipped: 0, failed: 0 },
      "param-sync": { created: 0, updated: 0, deleted: 0, skipped: 0, failed: 0 },
    },
    ...over,
  } as IntegrationOperationRecord;
}

describe("deployedSubjects", () => {
  test("a later cleanup removes the subject; operations are newest first", () => {
    const ops = [op({ operationType: "cleanup" }), op({ operationType: "apply" })];
    expect(deployedSubjects(ops, "t1")).toEqual([]);
  });

  test("a failed or partial cleanup leaves the earlier apply deployed", () => {
    for (const status of ["failed", "partial", "blocked"] as const) {
      const ops = [op({ operationType: "cleanup", status }), op({ operationType: "apply" })];
      expect(deployedSubjects(ops, "t1").map((s) => s.subjectId)).toEqual(["water-treatment"]);
    }
  });

  test("a noop cleanup counts as removed", () => {
    const ops = [op({ operationType: "cleanup", status: "noop" }), op({ operationType: "apply" })];
    expect(deployedSubjects(ops, "t1")).toEqual([]);
  });

  test("keeps applied template and standalone asset across factory names, ignores other target", () => {
    const ops = [
      op({ operationType: "apply" }),
      op({ operationType: "apply", templateId: undefined, assetId: "pump-001" }),
      op({ operationType: "apply", factoryName: "plant-b", templateId: "other" }),
      op({ operationType: "apply", targetId: "t2", templateId: "elsewhere" }),
    ];
    expect(deployedSubjects(ops, "t1").map((s) => `${s.kind}:${s.subjectId}`)).toEqual([
      "template:water-treatment",
      "asset:pump-001",
      "template:other",
    ]);
  });

  test("a failed apply is not a deployed subject", () => {
    expect(deployedSubjects([op({ operationType: "apply", status: "failed" })], "t1")).toEqual([]);
  });

  test("a noop apply after a cleanup counts as deployed: the resources were already there", () => {
    const ops = [
      op({ operationType: "apply", status: "noop" }),
      op({ operationType: "cleanup", status: "success" }),
    ];
    expect(deployedSubjects(ops, "t1").map((s) => s.subjectId)).toEqual(["water-treatment"]);
  });

  test("a newer failed or blocked re-apply leaves the earlier successful apply deployed", () => {
    for (const status of ["failed", "blocked"] as const) {
      const ops = [op({ operationType: "apply", status }), op({ operationType: "apply" })];
      expect(deployedSubjects(ops, "t1").map((s) => s.subjectId)).toEqual(["water-treatment"]);
    }
  });
});

describe("deployedSubjects with what the target reports", () => {
  const onEdge = { targetId: "t1", templateIds: ["acme-detroit", "water-treatment"], assetIds: [] };

  test("adds what the target holds without an apply record, and keeps logged times", () => {
    const subjects = deployedSubjects(
      [op({ operationType: "apply", completedAt: 7 })],
      "t1",
      onEdge,
    );

    expect(subjects).toEqual([
      { subjectId: "water-treatment", kind: "template", completedAt: 7 },
      { subjectId: "acme-detroit", kind: "template" },
    ]);
  });
});
