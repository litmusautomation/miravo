import type { FloorThing, Resolution, ResolveInput } from "../layout";

const ids = {
  rough: "cnc-op10",
  finish: "cnc-op20",
  transfer: "robot-transfer",
  press: "press-op40",
  inspect: "conveyor-inspect",
  pack: "robot-pack",
  compressor: "compressor-001",
  chiller: "chiller-001",
  pump: "pump-coolant",
  drive: "vfd-001",
  generator: "genset-001",
} as const;

export type DetroitIds = typeof ids;
const stations = [
  [ids.rough, "cnc-spindle", "OP10 · Rough machining"],
  [ids.finish, "cnc-spindle", "OP20 · Finish machining"],
  [ids.transfer, "industrial-robot", "Transfer arm"],
  [ids.press, "hydraulic-press", "OP40 · Press fit"],
  [ids.inspect, "belt-conveyor", "Inspection conveyor"],
  [ids.pack, "industrial-robot", "Packing arm"],
] as const;
const services = [
  [ids.compressor, "air-compressor", "Shop air compressor"],
  [ids.chiller, "industrial-chiller", "Process chiller"],
  [ids.pump, "centrifugal-pump", "Coolant pump"],
  [ids.drive, "variable-frequency-drive", "Pump drive"],
  [ids.generator, "diesel-generator", "Standby generator"],
] as const;
const equipment = [...stations, ...services];

export function ownsDetroit(assetIds: readonly string[], assets?: ResolveInput["assets"]): boolean {
  return (
    assetIds.length === equipment.length &&
    equipment.every(
      ([id, model]) =>
        assetIds.includes(id) && (!assets || assets.some((a) => a.id === id && a.model === model)),
    )
  );
}

export function resolveDetroit({ template, assets, line }: ResolveInput): Resolution<DetroitIds> {
  if (!ownsDetroit(template.assetIds, assets)) return { status: "mismatch" };
  if (!line) return { status: "pending" };
  if (
    line.line !== "detroit" ||
    line.stations.length !== stations.length ||
    stations.some(([id], i) => line.stations[i]?.id !== id) ||
    line.buffers.length !== stations.length - 1 ||
    line.buffers.some((b, i) => b.after !== stations[i]?.[0])
  )
    return { status: "mismatch" };
  return { status: "ready", ids };
}

export function detroitThings(): readonly FloorThing[] {
  return equipment.map(([id, , name], i) => ({
    key: id,
    assetId: id,
    name,
    kind: i < stations.length ? "station" : "utility",
    area: i < stations.length ? "Line 1" : "Utilities",
  }));
}
