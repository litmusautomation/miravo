import type { AssetModel, MiravoTemplate, ValidationIssue } from "@miravo/shared";
import { NUMERIC_DATA_TYPES } from "@miravo/shared";
import { bindingMediumIssue } from "./asset-display.ts";

interface ExplicitAsset {
  readonly model: string;
}

function collectExplicitAssets(template: MiravoTemplate): ReadonlyMap<string, ExplicitAsset> {
  const assets = new Map<string, ExplicitAsset>();
  for (const area of template.areas) {
    for (const line of area.lines) {
      for (const assignment of line.assets) {
        if (assignment.id) assets.set(assignment.id, { model: assignment.model });
      }
    }
  }
  return assets;
}

/**
 * Validate cross-asset input bindings (`assets[].inputs`) against the models.
 * Self-binding is allowed: it is previous-substep feedback.
 */
export function validateTemplateInputs(
  template: MiravoTemplate,
  models: ReadonlyMap<string, AssetModel>,
  templatePath: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const sources = collectExplicitAssets(template);
  for (const [ai, area] of template.areas.entries()) {
    for (const [li, line] of area.lines.entries()) {
      for (const [si, asset] of line.assets.entries()) {
        const model = models.get(asset.model);
        for (const [port, binding] of Object.entries(asset.inputs ?? {})) {
          const path = `areas[${ai}].lines[${li}].assets[${si}].inputs.${port}`;
          const prefix = `Template "${templatePath}", asset "${asset.id ?? asset.model}" (${asset.model}), ${path}:`;
          const declared = Object.keys(model?.inputs ?? {});
          if (model && !model.inputs?.[port]) {
            issues.push({
              severity: "error",
              message: `${prefix} model "${asset.model}" has no input port "${port}".`,
              fix: `Bind one of: ${declared.length > 0 ? declared.join(", ") : "(model declares no inputs; add an inputs section to the model first)"}.`,
            });
          }

          const portDef = model?.inputs?.[port];
          const dataOnly = binding.pipe === false;
          if (dataOnly && portDef !== undefined && portDef.flow === undefined) {
            issues.push({
              severity: "error",
              message: `${prefix} binding sets pipe: false but input "${port}" of model "${asset.model}" is already a signal, so it draws no pipe.`,
              fix: "The port is already a signal; remove `pipe: false` from the binding.",
            });
          }
          const mediumIssue = bindingMediumIssue(port, asset.model, portDef, binding);
          if (mediumIssue !== undefined) {
            issues.push({
              severity: "error",
              message: `${prefix} ${mediumIssue.message}`,
              fix: mediumIssue.fix,
            });
          }
          if (
            !dataOnly &&
            portDef !== undefined &&
            portDef.flow === undefined &&
            binding.medium !== undefined
          ) {
            issues.push({
              severity: "error",
              message: `${prefix} binding sets medium "${binding.medium}" but input "${port}" of model "${asset.model}" is a signal, not a physical port.`,
              fix: `Add flow: in or flow: out to input "${port}" in model "${asset.model}", or remove medium from the binding.`,
            });
          }

          const source = sources.get(binding.asset);
          if (!source) {
            issues.push({
              severity: "error",
              message: `${prefix} source asset "${binding.asset}" is not an asset id in this template.`,
              fix: `Set inputs.${port}.asset to the explicit "id" of an asset assignment (known ids: ${[...sources.keys()].join(", ") || "none, add id: to the source assignment"}).`,
            });
            continue;
          }

          const sourceModel = models.get(source.model);
          if (!sourceModel) continue;
          const sourceMember = sourceModel.members[binding.member];
          if (!sourceMember) {
            issues.push({
              severity: "error",
              message: `${prefix} asset "${binding.asset}" (${source.model}) has no member "${binding.member}".`,
              fix: `Set inputs.${port}.member to a numeric member of model "${source.model}".`,
            });
          } else if (!NUMERIC_DATA_TYPES.has(sourceMember.data_type)) {
            issues.push({
              severity: "error",
              message: `${prefix} member "${binding.member}" of "${binding.asset}" has data_type "${sourceMember.data_type}"; input ports read numbers.`,
              fix: `Bind a numeric member (Double, Float, Int32, UInt16 or UInt32) of model "${source.model}".`,
            });
          }
        }
      }
    }
  }
  return issues;
}
