import { readdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { MiravoTemplate } from "@miravo/shared";
import { TEMPLATE_FILE_EXTENSION, templateIdFor } from "@miravo/shared";

/** Collect all unique model names referenced by a template's asset assignments. */
export function collectReferencedModels(template: MiravoTemplate): Set<string> {
  const models = new Set<string>();
  forEachAssetAssignment(template, (_area, _line, assignment) => models.add(assignment.model));
  return models;
}

/** Build a UNS base path from template namespace, area, and line. */
export function buildUNSBasePath(
  template: MiravoTemplate,
  areaName: string,
  lineName: string,
): string {
  const segments: string[] = [];
  const ns = template.namespace;
  if (ns !== undefined) {
    if ("enterprise" in ns) {
      segments.push(ns.enterprise, ns.site);
    } else if ("prefix" in ns) {
      segments.push(ns.prefix);
    }
  }
  segments.push(areaName, lineName);
  return segments.join("/");
}

/** Iterate all asset assignments across all areas and lines. */
export function forEachAssetAssignment(
  template: MiravoTemplate,
  callback: (
    area: MiravoTemplate["areas"][number],
    line: MiravoTemplate["areas"][number]["lines"][number],
    assignment: MiravoTemplate["areas"][number]["lines"][number]["assets"][number],
  ) => void,
): void {
  for (const area of template.areas) {
    for (const line of area.lines) {
      for (const assignment of line.assets) {
        callback(area, line, assignment);
      }
    }
  }
}

/**
 * Template id for an entry file: the catalog bundle id when it is one, the entry file stem when
 * it is the only `.miravo.yaml` in its folder (a local bundle), otherwise the slug of the
 * template name. Runtime load, boot and the LE planner all go through here.
 */
export function templateIdForEntry(
  entryPath: string,
  template: Pick<MiravoTemplate, "name">,
  catalogBundleId?: string | undefined,
): string {
  return templateIdFor({
    bundleId: catalogBundleId ?? localBundleId(entryPath),
    templateName: template.name,
  });
}

function localBundleId(entryPath: string): string | undefined {
  try {
    const entries = readdirSync(dirname(entryPath)).filter((entry) =>
      entry.endsWith(TEMPLATE_FILE_EXTENSION),
    );
    const only = entries.length === 1 ? entries[0] : undefined;
    return only !== undefined && only === basename(entryPath)
      ? basename(entryPath, TEMPLATE_FILE_EXTENSION)
      : undefined;
  } catch {
    return undefined;
  }
}
