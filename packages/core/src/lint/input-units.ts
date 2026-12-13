import { bindingList } from "@miravo/shared";
import { bundleRelativePath } from "./realism.ts";
import type { Diagnostic, ParsedTemplateBundle } from "./types.ts";

/** Warn when an input binding connects a port and a source member that declare different units. */
export function checkInputBindingUnits(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const models = new Map(env.models.map(({ doc }) => [doc.model.name, doc]));
  const assignments = env.entry.doc.areas.flatMap((area) =>
    area.lines.flatMap((line) => line.assets),
  );
  const modelByAssetId = new Map(assignments.flatMap((a) => (a.id ? [[a.id, a.model]] : [])));
  const file = bundleRelativePath(env.bundleRoot, env.entry.path);

  for (const assignment of assignments) {
    const portDefs = models.get(assignment.model)?.inputs;
    for (const [port, written] of Object.entries(assignment.inputs ?? {})) {
      for (const binding of bindingList(written)) {
        const portUnit = portDefs?.[port]?.unit;
        const sourceModel = modelByAssetId.get(binding.asset);
        const member = sourceModel ? models.get(sourceModel)?.members[binding.member] : undefined;
        const memberUnit = member && "unit" in member ? member.unit : undefined;
        if (!portUnit || !memberUnit || portUnit === memberUnit) continue;
        diagnostics.push({
          file,
          severity: "warning",
          code: "INPUT_UNIT_MISMATCH",
          category: "correctness",
          message: `Input "${port}" of "${assignment.id ?? assignment.model}" (${portUnit}) is bound to "${binding.asset}.${binding.member}" (${memberUnit}).`,
          hint: `Bind a port declared in ${memberUnit} on model "${assignment.model}", or convert the units.`,
        });
      }
    }
  }

  return diagnostics;
}
