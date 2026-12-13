import type { AssetModel, MiravoTemplate, ValidationIssue } from "@miravo/shared";
import { validateTemplateFlows } from "./line/plant-flow-validate.ts";
import { validateTemplateInputs } from "./template-inputs.ts";
import { validateTemplateLifecycle } from "./template-lifecycle.ts";
import { validateTemplateParameters } from "./template-parameters.ts";

/** Every check a template gets against its models, shared by `validate`, `lint` and `start`. */
export function validateTemplateModels(
  template: MiravoTemplate,
  models: ReadonlyMap<string, AssetModel>,
  templatePath: string,
): ValidationIssue[] {
  return [
    ...validateTemplateParameters(template, models, templatePath),
    ...validateTemplateInputs(template, models, templatePath),
    ...validateTemplateLifecycle(template, models, templatePath),
    ...validateTemplateFlows(template, models, templatePath),
  ];
}
