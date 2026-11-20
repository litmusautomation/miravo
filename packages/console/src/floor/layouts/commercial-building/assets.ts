import { type PathRole, resolveByPath } from "../by-path";
import type { FloorThing, Resolution, ResolveInput } from "../layout";

interface BuildingIds {
  readonly rtu1: string;
  readonly rtu2: string;
  readonly rtu3: string;
  readonly chiller: string;
  readonly chwPump: string;
  readonly boiler: string;
  readonly hwPump: string;
  readonly fanA: string;
  readonly fanB: string;
  readonly genset: string;
}

type Role = keyof BuildingIds;

const ROLES: readonly PathRole<Role>[] = [
  ["rtu1", "hvac-rtu", "hvac", "floor-1", 0],
  ["rtu2", "hvac-rtu", "hvac", "floor-2", 0],
  ["rtu3", "hvac-rtu", "hvac", "floor-3", 0],
  ["chiller", "industrial-chiller", "chilled-water", "plant", 0],
  ["chwPump", "centrifugal-pump", "chilled-water", "plant", 0],
  ["boiler", "hot-water-boiler", "heating", "boiler-room", 0],
  ["hwPump", "centrifugal-pump", "heating", "boiler-room", 0],
  ["fanA", "ac-induction-motor", "electrical", "ahu-fans", 0],
  ["fanB", "ac-induction-motor", "electrical", "ahu-fans", 1],
  ["genset", "diesel-generator", "electrical", "emergency-power", 0],
];

const resolveBuildingIds = (input: ResolveInput): Resolution<BuildingIds> =>
  resolveByPath(ROLES, input);

function buildingThings(ids: BuildingIds): readonly FloorThing[] {
  const thing = (id: string, name: string, area: string): FloorThing => ({
    key: id,
    assetId: id,
    name,
    kind: "utility",
    area,
  });
  return [
    thing(ids.rtu1, "Rooftop unit · floor 1", "HVAC"),
    thing(ids.rtu2, "Rooftop unit · floor 2", "HVAC"),
    thing(ids.rtu3, "Rooftop unit · floor 3", "HVAC"),
    thing(ids.chiller, "Chiller", "Chilled water"),
    thing(ids.chwPump, "Chilled-water pump", "Chilled water"),
    thing(ids.boiler, "Hot-water boiler", "Heating"),
    thing(ids.hwPump, "Heating circulation pump", "Heating"),
    thing(ids.fanA, "AHU supply fan 1", "Electrical"),
    thing(ids.fanB, "AHU supply fan 2", "Electrical"),
    thing(ids.genset, "Emergency generator", "Electrical"),
  ];
}

export type { BuildingIds };
export { buildingThings, resolveBuildingIds };
