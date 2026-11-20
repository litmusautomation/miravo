import type { AssetModel, MiravoTemplate, ValidationIssue } from "@miravo/shared";

import { isBoundRangePhrase, numericOverrideError } from "./parameter-validation.ts";

export function validateTemplateParameters(
  template: MiravoTemplate,
  models: ReadonlyMap<string, AssetModel>,
  templatePath: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const [ai, area] of template.areas.entries()) {
    for (const [li, line] of area.lines.entries()) {
      for (const [si, asset] of line.assets.entries()) {
        const model = models.get(asset.model);
        if (!model) continue;
        const path = `areas[${ai}].lines[${li}].assets[${si}].parameters`;
        for (const [name, value] of Object.entries(asset.parameters ?? {})) {
          const allowed = numericOverrideError(model.parameters?.[name], value);
          if (!allowed) continue;
          issues.push({
            severity: "error",
            message: `Template "${templatePath}", asset "${asset.id ?? asset.model}" (${asset.model}): invalid ${name}=${value}; allowed: ${allowed}.`,
            fix: `Set ${name} ${isBoundRangePhrase(allowed) ? allowed : `to ${allowed}`} in ${path}.`,
          });
        }
      }
    }
  }
  return issues;
}
