import type { FloorThing, Resolution, ResolveInput } from "../layout";

function detroitIds(prefix: string) {
  return {
    rough: `${prefix}cnc-op10`,
    finish: `${prefix}cnc-op20`,
    transfer: `${prefix}robot-transfer`,
    press: `${prefix}press-op40`,
    inspect: `${prefix}conveyor-inspect`,
    pack: `${prefix}robot-pack`,
    compressor: `${prefix}compressor-001`,
    chiller: `${prefix}chiller-001`,
    pump: `${prefix}pump-coolant`,
    drive: `${prefix}vfd-001`,
    generator: `${prefix}genset-001`,
  } as const;
}

export type DetroitIds = ReturnType<typeof detroitIds>;
const namespaces = [detroitIds(""), detroitIds("acme-detroit-")];
const stations = [
  ["rough", "cnc-spindle", "OP10 · Rough machining"],
  ["finish", "cnc-spindle", "OP20 · Finish machining"],
  ["transfer", "industrial-robot", "Transfer arm"],
  ["press", "hydraulic-press", "OP40 · Press fit"],
  ["inspect", "belt-conveyor", "Inspection conveyor"],
  ["pack", "industrial-robot", "Packing arm"],
] as const;
export const trayCapacities = [10, 10, 5, 5, 5] as const;
const services = [
  ["compressor", "air-compressor", "Shop air compressor"],
  ["chiller", "industrial-chiller", "Process chiller"],
  ["pump", "centrifugal-pump", "Coolant pump"],
  ["drive", "variable-frequency-drive", "Pump drive"],
  ["generator", "standby-generator", "Standby generator"],
] as const;
const equipment = [...stations, ...services];

export function resolveDetroit({ template, assets, line }: ResolveInput): Resolution<DetroitIds> {
  if (template.assetIds.length !== equipment.length) return { status: "mismatch" };
  const ids = namespaces.find((candidate) =>
    equipment.every(([role, model]) => {
      const id = candidate[role];
      const installed = assets.find((a) => a.id === id)?.model;
      return (
        template.assetIds.includes(id) &&
        (installed === model || (role === "generator" && installed === "diesel-generator"))
      );
    }),
  );
  if (!ids) return { status: "mismatch" };
  if (!line) return { status: "pending" };
  if (
    line.line !== "detroit" ||
    line.stations.length !== stations.length ||
    stations.some(([role], i) => line.stations[i]?.id !== ids[role]) ||
    line.buffers.length !== stations.length - 1 ||
    line.buffers.some(
      (b, i) => b.after !== line.stations[i]?.id || b.capacity !== trayCapacities[i],
    )
  )
    return { status: "mismatch" };
  return { status: "ready", ids };
}

export function detroitThings(ids: DetroitIds): readonly FloorThing[] {
  return equipment.map(([role, , name], i) => ({
    key: ids[role],
    assetId: ids[role],
    name,
    kind: i < stations.length ? "station" : "utility",
    area: i < stations.length ? "Line 1" : "Utilities",
  }));
}
