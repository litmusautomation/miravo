import { PRODUCTION_MEMBERS } from "@miravo/core";
import type { AssetModel, MiravoTemplate } from "@miravo/shared";

/** Export station signals without changing the reusable model definition. */
export function productionModel(model: AssetModel): AssetModel {
  const members = { ...model.members };
  for (const [name, def] of PRODUCTION_MEMBERS)
    members[name] = { kind: "variable", data_type: def.dataType, access: "read" };
  return { ...model, members };
}
export function isTemplateStation(template: MiravoTemplate, id: string): boolean {
  return template.areas.some((a) =>
    a.lines.some((l) => l.flow?.stations.some((s) => s.asset === id)),
  );
}
export function isStationModel(template: MiravoTemplate, name: string): boolean {
  return template.areas.some((a) =>
    a.lines.some((l) =>
      l.assets.some(
        (asset) =>
          asset.model === name && asset.id && l.flow?.stations.some((s) => s.asset === asset.id),
      ),
    ),
  );
}
