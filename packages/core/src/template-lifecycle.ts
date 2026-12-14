import type { AssetModel, Fault, Lifecycle, MiravoTemplate, ValidationIssue } from "@miravo/shared";

export function maintenanceReferenceIssue(
  plan: NonNullable<Lifecycle["maintenance"]>,
  lifecycle: Lifecycle,
  faults: readonly Fault[] | undefined,
): ValidationIssue | undefined {
  const stages = lifecycle.stages.map((stage) => stage.name);
  for (const name of Object.keys(plan.after_stage_hours ?? {})) {
    if (!stages.includes(name))
      return {
        severity: "error",
        message: `after_stage_hours "${name}" is not a lifecycle stage.`,
        fix: `Use one of: ${stages.join(", ")}.`,
      };
  }
  for (const name of Object.keys(plan.repair_after_s ?? {})) {
    if (!faults?.some((fault) => fault.name === name))
      return {
        severity: "error",
        message: `repair_after_s "${name}" is not a model fault.`,
        fix: "Use a fault declared by this model or remove the repair.",
      };
  }
  return undefined;
}

/**
 * Validate per-asset maintenance plans (`assets[].maintenance`) and changeover member
 * resets (`shifts.changeovers[].resets`) against the models.
 */
export function validateTemplateLifecycle(
  template: MiravoTemplate,
  models: ReadonlyMap<string, AssetModel>,
  templatePath: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const modelById = new Map<string, AssetModel>();
  for (const [ai, area] of template.areas.entries()) {
    for (const [li, line] of area.lines.entries()) {
      for (const [si, asset] of line.assets.entries()) {
        const model = models.get(asset.model);
        if (!model) continue;
        if (asset.id) modelById.set(asset.id, model);
        const plan = asset.maintenance;
        if (!plan) continue;
        const prefix = `Template "${templatePath}", asset "${asset.id ?? asset.model}" (${asset.model}), areas[${ai}].lines[${li}].assets[${si}].maintenance:`;
        const stages = model.lifecycle?.stages.map((stage) => stage.name) ?? [];
        if (stages.length === 0) {
          issues.push({
            severity: "error",
            message: `${prefix} model "${asset.model}" has no lifecycle.`,
            fix: "Remove maintenance from this asset, or use a model that declares lifecycle stages.",
          });
        } else if (plan.restores_to !== undefined && !stages.includes(plan.restores_to)) {
          issues.push({
            severity: "error",
            message: `${prefix} restores_to "${plan.restores_to}" is not a lifecycle stage.`,
            fix: `Use one of: ${stages.join(", ")}.`,
          });
        } else if (model.lifecycle) {
          const issue = maintenanceReferenceIssue(plan, model.lifecycle, model.faults);
          if (issue) issues.push({ ...issue, message: `${prefix} ${issue.message}` });
        }
      }
    }
  }
  for (const [ci, rule] of (template.shifts?.changeovers ?? []).entries()) {
    const model = modelById.get(rule.station);
    if (!model) continue;
    const generated = Object.entries(model.members)
      .filter(
        ([name, member]) =>
          "generator" in member && member.generator && name !== model.lifecycle?.hours_member,
      )
      .map(([name]) => name);
    for (const name of rule.resets ?? []) {
      if (generated.includes(name)) continue;
      issues.push({
        severity: "error",
        message: `Template "${templatePath}", shifts.changeovers[${ci}] at "${rule.station}" resets "${name}", which is not a resettable generated member of model "${model.model.name}".`,
        fix: `Reset one of: ${generated.join(", ")}.`,
      });
    }
  }
  return issues;
}
