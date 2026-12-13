import type { InputBinding, MiravoTemplate } from "../types.ts";
import { normalizeAssetPrefix } from "./asset-naming.ts";

/**
 * The template with every explicit asset id, and every reference to one, prefixed with the
 * template id (when not already), so two loaded templates never share an asset id.
 */
export function scopeTemplateAssetIds(
  template: MiravoTemplate,
  templateId: string,
): MiravoTemplate {
  const scoped = (id: string) => normalizeAssetPrefix(templateId, id);
  const scopeBinding = (binding: InputBinding): InputBinding => ({
    ...binding,
    asset: scoped(binding.asset),
  });
  return {
    ...template,
    areas: template.areas.map((area) => ({
      ...area,
      lines: area.lines.map((line) => ({
        ...line,
        assets: line.assets.map((assignment) => ({
          ...assignment,
          ...(assignment.id !== undefined ? { id: scoped(assignment.id) } : {}),
          ...(assignment.inputs !== undefined
            ? {
                inputs: Object.fromEntries(
                  Object.entries(assignment.inputs).map(([port, bindings]) => [
                    port,
                    Array.isArray(bindings) ? bindings.map(scopeBinding) : scopeBinding(bindings),
                  ]),
                ),
              }
            : {}),
        })),
        ...(line.flow !== undefined
          ? {
              flow: {
                ...line.flow,
                stations: line.flow.stations.map((s) => ({ ...s, asset: scoped(s.asset) })),
              },
            }
          : {}),
      })),
    })),
    ...(template.shifts !== undefined
      ? {
          shifts: {
            ...template.shifts,
            changeovers: template.shifts.changeovers.map((c) => ({
              ...c,
              station: scoped(c.station),
            })),
          },
        }
      : {}),
    ...(template.pipes !== undefined
      ? {
          pipes: template.pipes.map((p) => ({ ...p, from: scoped(p.from), to: scoped(p.to) })),
        }
      : {}),
    ...(template.flows !== undefined
      ? {
          flows: template.flows.map((flow) => ({
            ...flow,
            ...(flow.power_available
              ? { power_available: scopeBinding(flow.power_available) }
              : {}),
            stages: flow.stages.map((stage) => ({
              ...stage,
              stations: stage.stations.map(scoped),
            })),
          })),
        }
      : {}),
  };
}

/** Each explicit asset id as {@link scopeTemplateAssetIds} scopes it, mapped to the id as written. */
export function writtenAssetIds(
  template: MiravoTemplate,
  templateId: string,
): ReadonlyMap<string, string> {
  const written = new Map<string, string>();
  for (const area of template.areas)
    for (const line of area.lines)
      for (const assignment of line.assets)
        if (assignment.id !== undefined)
          written.set(normalizeAssetPrefix(templateId, assignment.id), assignment.id);
  return written;
}
