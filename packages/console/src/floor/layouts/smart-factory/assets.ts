import type { FloorThing, Resolution, ResolveInput } from "../layout";

interface SmartFactoryIds {
  readonly cnc: string;
  readonly robot: string;
  readonly wash: string;
  readonly press: string;
  readonly test: string;
  readonly packer: string;
  readonly chiller: string;
  readonly comp: string;
  readonly receiver: string;
  readonly pump: string;
  readonly amr: string;
}

type Role = keyof SmartFactoryIds;

const STATIONS: readonly (readonly [Role, string])[] = [
  ["cnc", "cnc-spindle"],
  ["robot", "industrial-robot"],
  ["wash", "belt-conveyor"],
  ["press", "hydraulic-press"],
  ["test", "inspection-marker"],
  ["packer", "industrial-robot"],
];

const UTILITIES: readonly (readonly [Role, string])[] = [
  ["chiller", "industrial-chiller"],
  ["comp", "air-compressor"],
  ["receiver", "compressed-air-system"],
  ["pump", "centrifugal-pump"],
  ["amr", "industrial-robot"],
];

function resolveSmartFactoryIds({
  template,
  assets,
  line,
}: ResolveInput): Resolution<SmartFactoryIds> {
  if (line === undefined) return { status: "pending" };
  const owned = new Set(template.assetIds);
  const modelOf = new Map(assets.filter((a) => owned.has(a.id)).map((a) => [a.id, a.model]));
  const ids = new Map<Role, string>();
  for (const [i, [role, model]] of STATIONS.entries()) {
    const id = line.stations[i]?.id;
    if (!id || modelOf.get(id) !== model) return { status: "mismatch" };
    ids.set(role, id);
  }
  const stationIds = new Set(ids.values());
  for (const [role, model] of UTILITIES) {
    const units = [...modelOf].filter(([a, m]) => m === model && !stationIds.has(a));
    const id = units.length === 1 ? units[0]?.[0] : undefined;
    if (!id) return { status: "mismatch" };
    ids.set(role, id);
  }
  const get = (role: Role) => ids.get(role) ?? "";
  return {
    status: "ready",
    ids: {
      cnc: get("cnc"),
      robot: get("robot"),
      wash: get("wash"),
      press: get("press"),
      test: get("test"),
      packer: get("packer"),
      chiller: get("chiller"),
      comp: get("comp"),
      receiver: get("receiver"),
      pump: get("pump"),
      amr: get("amr"),
    },
  };
}

function smartFactoryThings(ids: SmartFactoryIds): readonly FloorThing[] {
  return [
    { key: ids.cnc, assetId: ids.cnc, name: "CNC machining centre", kind: "station" },
    { key: ids.robot, assetId: ids.robot, name: "Unload robot", kind: "station" },
    { key: ids.wash, assetId: ids.wash, name: "Parts washer", kind: "station" },
    { key: ids.press, assetId: ids.press, name: "Hydraulic press", kind: "station" },
    { key: ids.test, assetId: ids.test, name: "Inspection and marking", kind: "station" },
    { key: ids.packer, assetId: ids.packer, name: "Packing robot", kind: "station" },
    { key: ids.chiller, assetId: ids.chiller, name: "Process chiller", kind: "utility" },
    { key: ids.comp, assetId: ids.comp, name: "Air compressor", kind: "utility" },
    { key: ids.receiver, assetId: ids.receiver, name: "Air receiver", kind: "utility" },
    { key: ids.pump, assetId: ids.pump, name: "Coolant pump", kind: "utility" },
    { key: ids.amr, assetId: ids.amr, name: "AMR tote shuttle", kind: "utility" },
  ];
}

export type { SmartFactoryIds };
export { resolveSmartFactoryIds, smartFactoryThings };
