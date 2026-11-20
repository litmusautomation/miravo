import type { IntegrationTargetDeployments } from "@miravo/shared";
import type { IntegrationOperationRecord } from "@/lib/integration-api";

interface DeployedSubject {
  readonly subjectId: string;
  readonly kind: "template" | "asset";
  readonly completedAt?: number | undefined;
}

function deployedSubjects(
  operations: readonly IntegrationOperationRecord[],
  targetId: string,
  onEdge?: IntegrationTargetDeployments | undefined,
): readonly DeployedSubject[] {
  const seen = new Set<string>();
  const out: DeployedSubject[] = [];
  for (const op of operations) {
    if (op.targetId !== targetId) continue;
    const kind = op.templateId !== undefined ? "template" : "asset";
    const subjectId = op.templateId ?? op.assetId;
    if (subjectId === undefined) continue;
    const key = `${kind}:${subjectId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (op.operationType === "apply") {
      if (op.status === "success" || op.status === "partial" || op.status === "noop") {
        out.push({ subjectId, kind, completedAt: op.completedAt });
      } else {
        seen.delete(key);
      }
    } else if (op.status !== "success" && op.status !== "noop") {
      seen.delete(key);
    }
  }
  const logged = new Set(out.map((s) => `${s.kind}:${s.subjectId}`));
  const held: DeployedSubject[] = [
    ...(onEdge?.templateIds ?? []).map((subjectId) => ({ subjectId, kind: "template" as const })),
    ...(onEdge?.assetIds ?? []).map((subjectId) => ({ subjectId, kind: "asset" as const })),
  ];
  return [...out, ...held.filter((s) => !logged.has(`${s.kind}:${s.subjectId}`))];
}

export { deployedSubjects };
