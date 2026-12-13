import { PRODUCTION_MEMBERS, plantStationMemberDefs } from "@miravo/core";
import type { AssetModel, MemberDefinition, MiravoTemplate } from "@miravo/shared";
import { EngineeringUnitSchema } from "@miravo/shared";

type InjectedMembers = ReadonlyMap<string, MemberDefinition>;

/** Station members injected by the engine for this line or plant flow. */
export function injectedMembers(template: MiravoTemplate, id: string): InjectedMembers | undefined {
  for (const flow of template.flows ?? [])
    for (const stage of flow.stages)
      if (stage.stations.includes(id))
        return plantStationMemberDefs(new Map(), stage, !!flow.serials);
  const isLineStation = template.areas.some((a) =>
    a.lines.some((l) => l.flow?.stations.some((s) => s.asset === id)),
  );
  return isLineStation ? PRODUCTION_MEMBERS : undefined;
}

function withMembers(model: AssetModel, injected: InjectedMembers): AssetModel {
  const members = { ...model.members };
  for (const [name, def] of injected)
    members[name] = {
      kind: "variable",
      data_type: def.dataType,
      access: "read",
      ...(def.unit ? { unit: EngineeringUnitSchema.parse(def.unit) } : {}),
    };
  return { ...model, members };
}

/** The model as one asset exports it: station signals added without changing the reusable model. */
export function assetModel(template: MiravoTemplate, model: AssetModel, id: string): AssetModel {
  const injected = injectedMembers(template, id);
  return injected ? withMembers(model, injected) : model;
}

/** The model as its Digital Twin exports it: the union of what every station of this model gets. */
export function twinModel(
  template: MiravoTemplate,
  model: AssetModel,
  name: string,
  s7Assets: ReadonlySet<string>,
): AssetModel {
  const injected = new Map<string, MemberDefinition>();
  for (const area of template.areas)
    for (const line of area.lines)
      for (const asset of line.assets)
        if (asset.model === name && asset.id)
          for (const [member, def] of injectedMembers(template, asset.id) ?? []) {
            if (member === "last_serial_history" && s7Assets.has(asset.id)) continue;
            injected.set(member, def);
          }
  return injected.size > 0 ? withMembers(model, injected) : model;
}
