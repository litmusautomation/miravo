import { type PathRole, resolveByPath } from "../by-path";
import type { FloorThing, Resolution, ResolveInput } from "../layout";

interface WaterIds {
  readonly rawPumpA: string;
  readonly rawPumpB: string;
  readonly rawTank: string;
  readonly blower: string;
  readonly dosePump: string;
  readonly mixer: string;
  readonly sludgePump: string;
  readonly clarifier: string;
  readonly clearWell: string;
  readonly distPumpA: string;
  readonly distPumpB: string;
}

type Role = keyof WaterIds;

const ROLES: readonly PathRole<Role>[] = [
  ["rawPumpA", "centrifugal-pump", "intake", "raw-inlet", 0],
  ["rawPumpB", "centrifugal-pump", "intake", "raw-inlet", 1],
  ["rawTank", "storage-tank", "intake", "raw-inlet", 0],
  ["blower", "air-compressor", "treatment", "aeration", 0],
  ["dosePump", "water-treatment-skid", "treatment", "chemical-dosing", 0],
  ["mixer", "ac-induction-motor", "treatment", "mixing", 0],
  ["sludgePump", "centrifugal-pump", "treatment", "clarifier", 0],
  ["clarifier", "storage-tank", "treatment", "clarifier", 0],
  ["clearWell", "storage-tank", "distribution", "clear-well", 0],
  ["distPumpA", "centrifugal-pump", "distribution", "distribution-pumps", 0],
  ["distPumpB", "centrifugal-pump", "distribution", "distribution-pumps", 1],
];

const resolveWaterIds = (input: ResolveInput): Resolution<WaterIds> => resolveByPath(ROLES, input);

function waterThings(ids: WaterIds): readonly FloorThing[] {
  const thing = (id: string, name: string, area: string): FloorThing => ({
    key: id,
    assetId: id,
    name,
    kind: "utility",
    area,
  });
  return [
    thing(ids.rawPumpA, "Raw pump A (duty)", "Intake"),
    thing(ids.rawPumpB, "Raw pump B (standby)", "Intake"),
    thing(ids.rawTank, "Raw water tank", "Intake"),
    thing(ids.blower, "Aeration blower", "Treatment"),
    thing(ids.dosePump, "Coagulant dosing pump", "Treatment"),
    thing(ids.mixer, "Flash mixer", "Treatment"),
    thing(ids.clarifier, "Clarifier", "Treatment"),
    thing(ids.sludgePump, "Sludge pump", "Treatment"),
    thing(ids.clearWell, "Clear well", "Distribution"),
    thing(ids.distPumpA, "Distribution pump A (duty)", "Distribution"),
    thing(ids.distPumpB, "Distribution pump B (standby)", "Distribution"),
  ];
}

export type { WaterIds };
export { resolveWaterIds, waterThings };
