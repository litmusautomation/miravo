import { type PathRole, resolveByPath } from "../by-path";
import type { FloorThing, Resolution, ResolveInput } from "../layout";

interface PharmaIds {
  readonly gowning: string;
  readonly zoneD: string;
  readonly zoneC: string;
  readonly zoneB: string;
  readonly rtuA: string;
  readonly rtuB: string;
  readonly chillerA: string;
  readonly chillerB: string;
  readonly pumpA: string;
  readonly pumpB: string;
  readonly buffer: string;
  readonly steam: string;
}

type Role = keyof PharmaIds;

const ROLES: readonly PathRole<Role>[] = [
  ["gowning", "cleanroom-zone", "cleanrooms", "gowning", 0],
  ["zoneD", "cleanroom-zone", "cleanrooms", "grade-d", 0],
  ["zoneC", "cleanroom-zone", "cleanrooms", "grade-c", 0],
  ["zoneB", "cleanroom-zone", "cleanrooms", "grade-b", 0],
  ["rtuA", "hvac-rtu", "make-up-air", "rooftop-units", 0],
  ["rtuB", "hvac-rtu", "make-up-air", "rooftop-units", 1],
  ["chillerA", "industrial-chiller", "utilities", "chilled-water", 0],
  ["chillerB", "industrial-chiller", "utilities", "chilled-water", 1],
  ["pumpA", "centrifugal-pump", "utilities", "chilled-water", 0],
  ["pumpB", "centrifugal-pump", "utilities", "chilled-water", 1],
  ["buffer", "storage-tank", "utilities", "chilled-water", 0],
  ["steam", "hot-water-boiler", "utilities", "clean-steam", 0],
];

const resolvePharmaIds = (input: ResolveInput): Resolution<PharmaIds> =>
  resolveByPath(ROLES, input);

function pharmaThings(ids: PharmaIds): readonly FloorThing[] {
  const thing = (id: string, name: string, area: string): FloorThing => ({
    key: id,
    assetId: id,
    name,
    kind: "utility",
    area,
  });
  return [
    thing(ids.gowning, "Gowning room", "Cleanrooms"),
    thing(ids.zoneD, "Grade D room", "Cleanrooms"),
    thing(ids.zoneC, "Grade C room", "Cleanrooms"),
    thing(ids.zoneB, "Grade B room", "Cleanrooms"),
    thing(ids.rtuA, "Make-up air unit 1", "Make-up air"),
    thing(ids.rtuB, "Make-up air unit 2", "Make-up air"),
    thing(ids.chillerA, "Chiller 1 (duty)", "Utilities"),
    thing(ids.chillerB, "Chiller 2 (standby)", "Utilities"),
    thing(ids.pumpA, "Chilled-water pump 1", "Utilities"),
    thing(ids.pumpB, "Chilled-water pump 2", "Utilities"),
    thing(ids.buffer, "Chilled-water buffer", "Utilities"),
    thing(ids.steam, "Humidification boiler", "Utilities"),
  ];
}

export type { PharmaIds };
export { pharmaThings, resolvePharmaIds };
