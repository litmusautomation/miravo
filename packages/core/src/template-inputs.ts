import type { AssetModel, MemberDefinition, MiravoTemplate, ValidationIssue } from "@miravo/shared";
import { bindingList, NUMERIC_DATA_TYPES } from "@miravo/shared";
import { bindingMediumIssue } from "./asset-display.ts";
import { plantStationMemberDefs } from "./line/members.ts";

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

/** Members the plant-flow layer injects into each flow station (production, lot, hold, release). */
function collectFlowStationMembers(
  template: MiravoTemplate,
): ReadonlyMap<string, ReadonlyMap<string, MemberDefinition>> {
  const injected = new Map<string, ReadonlyMap<string, MemberDefinition>>();
  for (const flow of template.flows ?? []) {
    for (const stage of flow.stages) {
      const defs = plantStationMemberDefs(new Map(), stage, !!flow.serials);
      for (const id of stage.stations) injected.set(id, defs);
    }
  }
  return injected;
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
  const flowMembers = collectFlowStationMembers(template);
  for (const [ai, area] of template.areas.entries()) {
    for (const [li, line] of area.lines.entries()) {
      for (const [si, asset] of line.assets.entries()) {
        const model = models.get(asset.model);
        for (const [port, written] of Object.entries(asset.inputs ?? {})) {
          const portPath = `areas[${ai}].lines[${li}].assets[${si}].inputs.${port}`;
          const declared = Object.keys(model?.inputs ?? {});
          if (model && !model.inputs?.[port]) {
            issues.push({
              severity: "error",
              message: `Template "${templatePath}", asset "${asset.id ?? asset.model}" (${asset.model}), ${portPath}: model "${asset.model}" has no input port "${port}".`,
              fix: `Bind one of: ${declared.length > 0 ? declared.join(", ") : "(model declares no inputs; add an inputs section to the model first)"}.`,
            });
          }
          const portDef = model?.inputs?.[port];
          for (const [bi, binding] of bindingList(written).entries()) {
            const target = Array.isArray(written) ? `${port}[${bi}]` : port;
            const path = Array.isArray(written) ? `${portPath}[${bi}]` : portPath;
            const prefix = `Template "${templatePath}", asset "${asset.id ?? asset.model}" (${asset.model}), ${path}:`;
            const dataOnly = binding.pipe === false;
            if (dataOnly && portDef !== undefined && portDef.flow === undefined) {
              issues.push({
                severity: "error",
                message: `${prefix} binding sets pipe: false but input "${port}" of model "${asset.model}" is already a signal, so it draws no pipe.`,
                fix: "The port is already a signal; remove `pipe: false` from the binding.",
              });
            }
            const mediumIssue = bindingMediumIssue(port, asset.model, portDef, binding, target);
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
                fix: `Set inputs.${target}.asset to the explicit "id" of an asset assignment (known ids: ${[...sources.keys()].join(", ") || "none, add id: to the source assignment"}).`,
              });
              continue;
            }

            const sourceModel = models.get(source.model);
            if (!sourceModel) continue;
            const flowMember = flowMembers.get(binding.asset)?.get(binding.member);
            const sourceMember = sourceModel.members[binding.member];
            const dataType = flowMember?.dataType ?? sourceMember?.data_type;
            if (dataType === undefined) {
              issues.push({
                severity: "error",
                message: `${prefix} asset "${binding.asset}" (${source.model}) has no member "${binding.member}".`,
                fix: `Set inputs.${target}.member to a numeric member of model "${source.model}"${flowMembers.has(binding.asset) ? " or of its plant-flow station members" : ""}.`,
              });
            } else if (!NUMERIC_DATA_TYPES.has(dataType)) {
              issues.push({
                severity: "error",
                message: `${prefix} member "${binding.member}" of "${binding.asset}" has data_type "${dataType}"; input ports read numbers.`,
                fix: `Bind a numeric member (Double, Float, Int32, UInt16 or UInt32) of model "${source.model}".`,
              });
            }
          }
        }
      }
    }
  }
  return issues;
}
