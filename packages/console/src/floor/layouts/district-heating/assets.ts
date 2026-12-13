import { type PathRole, resolveByPath } from "../by-path";
import type { FloorThing, Resolution, ResolveInput } from "../layout";

interface HeatingIds {
  readonly boilerA: string;
  readonly boilerB: string;
  readonly boilerC: string;
  readonly primaryA: string;
  readonly primaryB: string;
  readonly accumulator: string;
  readonly networkA: string;
  readonly networkB: string;
  readonly hospital: string;
  readonly university: string;
  readonly residential: string;
  readonly office: string;
}

type Role = keyof HeatingIds;

const ROLES: readonly PathRole<Role>[] = [
  ["boilerA", "hot-water-boiler", "heat-plant", "boilers", 0],
  ["boilerB", "hot-water-boiler", "heat-plant", "boilers", 1],
  ["boilerC", "hot-water-boiler", "heat-plant", "boilers", 2],
  ["primaryA", "centrifugal-pump", "heat-plant", "primary-loop", 0],
  ["primaryB", "centrifugal-pump", "heat-plant", "primary-loop", 1],
  ["accumulator", "thermal-buffer", "heat-plant", "primary-loop", 0],
  ["networkA", "centrifugal-pump", "network", "trunk-main", 0],
  ["networkB", "centrifugal-pump", "network", "trunk-main", 1],
  ["hospital", "heat-substation", "customers", "hospital", 0],
  ["university", "heat-substation", "customers", "university", 0],
  ["residential", "heat-substation", "customers", "residential", 0],
  ["office", "heat-substation", "customers", "office-park", 0],
];

const resolveHeatingIds = (input: ResolveInput): Resolution<HeatingIds> =>
  resolveByPath(ROLES, input);

function heatingThings(ids: HeatingIds): readonly FloorThing[] {
  const thing = (id: string, name: string, area: string): FloorThing => ({
    key: id,
    assetId: id,
    name,
    kind: "utility",
    area,
  });
  return [
    thing(ids.boilerA, "Boiler 1 (lead)", "Heat plant"),
    thing(ids.boilerB, "Boiler 2", "Heat plant"),
    thing(ids.boilerC, "Boiler 3", "Heat plant"),
    thing(ids.accumulator, "Thermal accumulator", "Heat plant"),
    thing(ids.primaryA, "Primary pump A", "Heat plant"),
    thing(ids.primaryB, "Primary pump B", "Heat plant"),
    thing(ids.networkA, "Network pump A", "Network"),
    thing(ids.networkB, "Network pump B", "Network"),
    thing(ids.hospital, "Hospital substation", "Customers"),
    thing(ids.university, "University substation", "Customers"),
    thing(ids.residential, "Residential substation", "Customers"),
    thing(ids.office, "Office park substation", "Customers"),
  ];
}

export type { HeatingIds };
export { heatingThings, resolveHeatingIds };
