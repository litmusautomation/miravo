import { writeStatus } from "../../logger.ts";
import type { ApplyPlan, ApplyScope } from "./le-plan.ts";
import { renderPlanHuman, renderPlanJSON } from "./le-plan.ts";

const VALID_SCOPE_VALUES = new Set<ApplyScope>(["devices", "models", "assets"]);

export function parseScopeOption(
  rawScope: string | undefined,
  defaultScope: readonly ApplyScope[],
): { readonly scope?: ApplyScope[]; readonly error?: string } {
  if (!rawScope) {
    return { scope: [...defaultScope] };
  }

  const requestedScope = rawScope
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);

  if (requestedScope.length === 0) {
    return { error: "--scope cannot be empty. Use a comma-separated list." };
  }

  const invalidScope = requestedScope.filter((v) => !VALID_SCOPE_VALUES.has(v as ApplyScope));
  if (invalidScope.length > 0) {
    return {
      error: `invalid --scope value(s): ${invalidScope.join(", ")}. Valid values: ${[...defaultScope].join(", ")}.`,
    };
  }

  const dedupedScope: ApplyScope[] = [];
  for (const value of requestedScope as ApplyScope[]) {
    if (!dedupedScope.includes(value)) {
      dedupedScope.push(value);
    }
  }
  return { scope: dedupedScope };
}

/** Write status message to stderr. */
export function writeStatusMessage(
  _json: boolean,
  message: string,
  _writeOutput: (msg: string) => void,
): void {
  writeStatus(message);
}

/** Write a plan to stdout in JSON or human format. */
export function writePlanOutput(
  plan: ApplyPlan,
  json: boolean,
  writeOutput: (msg: string) => void,
): void {
  if (json) {
    process.stdout.write(`${renderPlanJSON(plan)}\n`);
  } else {
    writeOutput(renderPlanHuman(plan));
  }
}
