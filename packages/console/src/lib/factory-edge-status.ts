import type { IntegrationTargetDeployments } from "@miravo/shared";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  fetchIntegrationOperations,
  fetchTargetDeployments,
  fetchTargets,
  type IntegrationOperationRecord,
  type LETarget,
} from "@/lib/integration-api";
import type { IntegrationSubject } from "@/lib/integration-apply-requests";
import { queryKeys } from "@/lib/query-keys";

interface EdgeCell {
  readonly status: "applied" | "failed" | "none";
  readonly operationType: "apply" | "cleanup";
  readonly targetId: string;
  readonly targetLabel: string;
  readonly completedAt?: number | undefined;
  readonly error?: string | undefined;
}

const NO_TARGETS: readonly LETarget[] = [];

const OPERATIONS_PAGE_LIMIT = 500;

function subjectKey(subject: IntegrationSubject): string {
  return subject.kind === "template"
    ? `template:${subject.templateId}`
    : `asset:${subject.assetId}`;
}

function edgeCellKey(subject: IntegrationSubject, targetId: string): string {
  return `${subjectKey(subject)}|${targetId}`;
}

function operationStatus(op: IntegrationOperationRecord): EdgeCell["status"] {
  if (op.operationType === "apply") {
    return op.status === "success" || op.status === "partial" || op.status === "noop"
      ? "applied"
      : "failed";
  }
  return op.status === "success" || op.status === "noop" ? "none" : "failed";
}

function deriveEdgeCells(operations: readonly IntegrationOperationRecord[]): Map<string, EdgeCell> {
  const cells = new Map<string, EdgeCell>();
  for (const op of operations) {
    const subject: IntegrationSubject | null =
      op.templateId !== undefined
        ? { kind: "template", templateId: op.templateId }
        : op.assetId !== undefined
          ? { kind: "asset", assetId: op.assetId, protocol: "modbus" }
          : null;
    if (!subject) continue;
    const key = edgeCellKey(subject, op.targetId);
    if (cells.has(key)) continue;
    cells.set(key, {
      status: operationStatus(op),
      operationType: op.operationType,
      targetId: op.targetId,
      targetLabel: op.targetLabel,
      completedAt: op.completedAt,
      error: op.error,
    });
  }
  return cells;
}

function targetDeploymentsQuery(targetId: string) {
  return {
    queryKey: queryKeys.integrations.deploymentsForTarget(targetId),
    queryFn: () => fetchTargetDeployments(targetId),
    retry: false,
  };
}

function addDeployedCells(
  cells: ReadonlyMap<string, EdgeCell>,
  deployments: readonly IntegrationTargetDeployments[],
  targets: readonly Pick<LETarget, "id" | "label">[],
): Map<string, EdgeCell> {
  const merged = new Map(cells);
  const labels = new Map(targets.map((t) => [t.id, t.label]));
  for (const { targetId, templateIds, assetIds } of deployments) {
    const subjects: IntegrationSubject[] = [
      ...templateIds.map((templateId): IntegrationSubject => ({ kind: "template", templateId })),
      ...assetIds.map(
        (assetId): IntegrationSubject => ({ kind: "asset", assetId, protocol: "modbus" }),
      ),
    ];
    for (const subject of subjects) {
      const key = edgeCellKey(subject, targetId);
      const logged = merged.get(key);
      if (logged && logged.status !== "none") continue;
      merged.set(key, {
        status: "applied",
        operationType: "apply",
        targetId,
        targetLabel: labels.get(targetId) ?? targetId,
      });
    }
  }
  return merged;
}

interface EdgeCellCounts {
  readonly applied: number;
  readonly failed: number;
}

function countEdgeCells(cells: ReadonlyMap<string, EdgeCell>, targetId?: string): EdgeCellCounts {
  let applied = 0;
  let failed = 0;
  for (const cell of cells.values()) {
    if (targetId !== undefined && cell.targetId !== targetId) continue;
    if (cell.status === "applied") applied += 1;
    else if (cell.status === "failed") failed += 1;
  }
  return { applied, failed };
}

function useEdgeCells() {
  const query = useQuery({
    queryKey: queryKeys.integrations.operationsFactory(),
    queryFn: () => fetchIntegrationOperations({ limit: OPERATIONS_PAGE_LIMIT }),
  });
  const targetsQuery = useQuery({
    queryKey: queryKeys.integrations.targets(),
    queryFn: () => fetchTargets(),
  });
  const targets = targetsQuery.data ?? NO_TARGETS;
  const deployments = useQueries({
    queries: targets.map((target) => targetDeploymentsQuery(target.id)),
    combine: (results) => results.flatMap((result) => (result.data ? [result.data] : [])),
  });
  const cells = useMemo(
    () => addDeployedCells(deriveEdgeCells(query.data?.operations ?? []), deployments, targets),
    [query.data, deployments, targets],
  );
  return { query, cells };
}

export type { EdgeCell };
export {
  addDeployedCells,
  countEdgeCells,
  deriveEdgeCells,
  edgeCellKey,
  targetDeploymentsQuery,
  useEdgeCells,
};
