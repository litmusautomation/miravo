import type { ProtocolName } from "@miravo/shared";

// --- Scope ---

export type ApplyScope = "devices" | "models" | "assets";

// --- Plan actions ---

export type PlanAction = "create" | "update" | "replace" | "delete" | "noop" | "blocked";

export interface PlanEntry {
  readonly action: PlanAction;
  readonly resourceType: "device" | "model" | "asset" | "param-sync";
  readonly name: string;
  readonly resourceId?: string | undefined;
  readonly protocol?: ProtocolName | undefined;
  readonly endpoint?: string | undefined;
  readonly detail?: string | undefined;
  readonly blockReason?: string | undefined;
}

// --- Plan ---

export interface ApplyPlan {
  readonly sourceMode: "static" | "managed";
  readonly targetHost: string;
  readonly sourceHostname: string | undefined;
  readonly scope: readonly ApplyScope[];
  readonly filters: {
    readonly area?: string | undefined;
    readonly line?: string | undefined;
    readonly asset?: string | undefined;
  };
  readonly entries: readonly PlanEntry[];
}

// --- Rendering ---

export function renderPlanHuman(plan: ApplyPlan): string {
  const lines: string[] = [];
  switch (plan.sourceMode) {
    case "static":
      lines.push("Source: static template");
      break;
    case "managed":
      break;
    default: {
      const _never: never = plan.sourceMode;
      throw new Error(`Unknown plan source mode: ${_never}`);
    }
  }
  lines.push(`Target LE: ${plan.targetHost}`);
  if (plan.sourceHostname) {
    lines.push(`Source hostname: ${plan.sourceHostname}`);
  }
  lines.push(`Scope: ${plan.scope.join(",")}`);

  const filterParts: string[] = [];
  if (plan.filters.area) filterParts.push(`area=${plan.filters.area}`);
  if (plan.filters.line) filterParts.push(`line=${plan.filters.line}`);
  if (plan.filters.asset) filterParts.push(`asset=${plan.filters.asset}`);
  if (filterParts.length > 0) {
    lines.push(`Selection: ${filterParts.join(" ")}`);
  }

  lines.push("");
  lines.push("Actions:");

  const actions = plan.entries.filter((e) => e.action !== "blocked");
  if (actions.length === 0) {
    lines.push("  (none)");
  } else {
    for (const entry of actions) {
      const proto = entry.protocol
        ? ` [${entry.protocol}${entry.endpoint ? ` → ${entry.endpoint}` : ""}]`
        : "";
      lines.push(
        `  ${entry.action.toUpperCase()} ${entry.resourceType} ${entry.name}${proto}${entry.detail ? ` ${entry.detail}` : ""}`,
      );
    }
  }

  const blockers = plan.entries.filter((e) => e.action === "blocked");
  lines.push("");
  lines.push("Blockers:");
  if (blockers.length === 0) {
    lines.push("  none");
  } else {
    for (const entry of blockers) {
      lines.push(`  BLOCKED ${entry.resourceType} ${entry.name} — ${entry.blockReason}`);
    }
  }

  return lines.join("\n");
}

export function renderPlanJSON(plan: ApplyPlan): string {
  return JSON.stringify(plan, null, 2);
}
