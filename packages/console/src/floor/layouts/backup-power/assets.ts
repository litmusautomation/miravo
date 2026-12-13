import { type PathRole, resolveByPath } from "../by-path";
import type { FloorThing, Resolution, ResolveInput } from "../layout";

interface BackupIds {
  readonly switchgear: string;
  readonly receiver: string;
  readonly genA: string;
  readonly genB: string;
  readonly genC: string;
  readonly bulk: string;
  readonly day: string;
  readonly chillerA: string;
  readonly chillerB: string;
  readonly pumpA: string;
  readonly pumpB: string;
  readonly compressor: string;
  readonly fan: string;
}

type Role = keyof BackupIds;

const ROLES: readonly PathRole<Role>[] = [
  ["switchgear", "automatic-switchgear", "power", "distribution", 0],
  ["receiver", "compressed-air-system", "support", "start-air", 0],
  ["genA", "diesel-generator", "power", "gensets", 0],
  ["genB", "diesel-generator", "power", "gensets", 1],
  ["genC", "diesel-generator", "power", "gensets", 2],
  ["bulk", "storage-tank", "fuel", "storage", 0],
  ["day", "storage-tank", "fuel", "storage", 1],
  ["chillerA", "industrial-chiller", "cooling", "chiller-plant", 0],
  ["chillerB", "industrial-chiller", "cooling", "chiller-plant", 1],
  ["pumpA", "centrifugal-pump", "cooling", "chilled-water", 0],
  ["pumpB", "centrifugal-pump", "cooling", "chilled-water", 1],
  ["compressor", "air-compressor", "support", "start-air", 0],
  ["fan", "ac-induction-motor", "support", "ventilation", 0],
];

const resolveBackupIds = (input: ResolveInput): Resolution<BackupIds> =>
  resolveByPath(ROLES, input);

function backupThings(ids: BackupIds): readonly FloorThing[] {
  const thing = (id: string, name: string, area: string): FloorThing => ({
    key: id,
    assetId: id,
    name,
    kind: "utility",
    area,
  });
  return [
    thing(ids.switchgear, "Automatic switchgear", "Power"),
    thing(ids.genA, "Genset A (duty)", "Power"),
    thing(ids.genB, "Genset B (duty)", "Power"),
    thing(ids.genC, "Genset C (reserve)", "Power"),
    thing(ids.bulk, "Bulk fuel tank", "Fuel"),
    thing(ids.day, "Day tank", "Fuel"),
    thing(ids.chillerA, "Chiller A", "Cooling"),
    thing(ids.chillerB, "Chiller B", "Cooling"),
    thing(ids.pumpA, "Chilled-water pump 1", "Cooling"),
    thing(ids.pumpB, "Chilled-water pump 2", "Cooling"),
    thing(ids.compressor, "Start-air compressor", "Support"),
    thing(ids.receiver, "Start-air receiver", "Support"),
    thing(ids.fan, "Hall ventilation fan", "Support"),
  ];
}

export type { BackupIds };
export { backupThings, resolveBackupIds };
