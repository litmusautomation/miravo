import { type PathRole, resolveByPath } from "../by-path";
import type { FloorThing, Resolution, ResolveInput } from "../layout";

interface KestrelIds {
  readonly booth: string;
  readonly kettle: string;
  readonly mix1: string;
  readonly mix2: string;
  readonly coater: string;
  readonly roomB: string;
  readonly roomA: string;
  readonly cutter: string;
  readonly pouch: string;
  readonly cartoner: string;
  readonly casePacker: string;
  readonly dock: string;
  readonly ac1: string;
  readonly ac2: string;
  readonly airSys: string;
  readonly chiller: string;
  readonly water: string;
  readonly ahu: string;
  readonly boiler: string;
  readonly blendMeter: string;
  readonly bldgMeter: string;
  readonly coatMeter: string;
  readonly gasMeter: string;
  readonly mainMeter: string;
  readonly packMeter: string;
  readonly utilMeter: string;
  readonly ems: string;
  readonly weather: string;
}

type Role = keyof KestrelIds;

const ROLES: readonly PathRole<Role>[] = [
  ["booth", "dispensing-booth", "blending", "gel-prep", 0],
  ["kettle", "process-kettle", "blending", "gel-prep", 0],
  ["mix1", "vacuum-planetary-mixer", "blending", "gel-prep", 0],
  ["mix2", "vacuum-planetary-mixer", "blending", "gel-prep", 1],
  ["coater", "slot-die-coater", "coating", "coating-line", 0],
  ["roomA", "curing-room", "curing", "curing-rooms", 0],
  ["roomB", "curing-room", "curing", "curing-rooms", 1],
  ["cutter", "rotary-die-cutter", "packaging", "packing-line", 0],
  ["pouch", "pouching-machine", "packaging", "packing-line", 0],
  ["cartoner", "cartoner", "packaging", "packing-line", 0],
  ["casePacker", "case-packer", "packaging", "packing-line", 0],
  ["dock", "dock-counter", "warehouse", "dispatch", 0],
  ["ac1", "air-compressor", "utility_plant", "compressed-air", 0],
  ["ac2", "air-compressor", "utility_plant", "compressed-air", 1],
  ["airSys", "compressed-air-system", "utility_plant", "compressed-air", 0],
  ["chiller", "industrial-chiller", "utility_plant", "process-cooling", 0],
  ["water", "purified-water-system", "utility_plant", "purified-water", 0],
  ["ahu", "hvac-rtu", "building_services", "hall-hvac", 0],
  ["boiler", "hot-water-boiler", "building_services", "hall-hvac", 0],
  ["blendMeter", "utility-meter", "building_services", "metering", 0],
  ["bldgMeter", "utility-meter", "building_services", "metering", 1],
  ["coatMeter", "utility-meter", "building_services", "metering", 2],
  ["gasMeter", "utility-meter", "building_services", "metering", 3],
  ["mainMeter", "utility-meter", "building_services", "metering", 4],
  ["packMeter", "utility-meter", "building_services", "metering", 5],
  ["utilMeter", "utility-meter", "building_services", "metering", 6],
  ["ems", "cleanroom-zone", "building_services", "monitoring", 0],
  ["weather", "weather-station", "building_services", "monitoring", 0],
];

const resolveKestrelIds = (input: ResolveInput): Resolution<KestrelIds> =>
  resolveByPath(ROLES, input);

/** The power meters in their cabinet row, west to east: the main meter first, then its sub-meters. */
const meterRow = (ids: KestrelIds): readonly string[] => [
  ids.mainMeter,
  ids.blendMeter,
  ids.coatMeter,
  ids.packMeter,
  ids.bldgMeter,
  ids.utilMeter,
];

function kestrelThings(ids: KestrelIds): readonly FloorThing[] {
  const thing = (
    id: string,
    name: string,
    area: string,
    kind: FloorThing["kind"] = "utility",
  ): FloorThing => ({ key: id, assetId: id, name, kind, area });
  const station = (id: string, name: string, area: string) => thing(id, name, area, "station");
  return [
    station(ids.booth, "Dispensing booth", "Blending"),
    station(ids.kettle, "Kettle", "Blending"),
    station(ids.mix1, "Planetary mixer 1", "Blending"),
    station(ids.mix2, "Planetary mixer 2", "Blending"),
    station(ids.coater, "Slot-die coater", "Coating"),
    station(ids.roomB, "Curing room B", "Curing"),
    station(ids.roomA, "Curing room A", "Curing"),
    station(ids.cutter, "Rotary die cutter", "Packaging"),
    station(ids.pouch, "Pouching machine", "Packaging"),
    station(ids.cartoner, "Cartoner", "Packaging"),
    station(ids.casePacker, "Case packer", "Packaging"),
    station(ids.dock, "Dock case counter", "Warehouse"),
    thing(ids.ac1, "Air compressor 1", "Utility plant"),
    thing(ids.ac2, "Air compressor 2", "Utility plant"),
    thing(ids.airSys, "Compressed air system", "Utility plant"),
    thing(ids.chiller, "Process chiller", "Utility plant"),
    thing(ids.water, "Purified water system", "Utility plant"),
    thing(ids.ahu, "Production hall air handler", "Building services"),
    thing(ids.boiler, "Heating hot water boiler", "Building services"),
    thing(ids.gasMeter, "Natural gas meter", "Building services"),
    thing(ids.mainMeter, "Main power meter", "Building services"),
    thing(ids.blendMeter, "Blending sub-meter", "Building services"),
    thing(ids.coatMeter, "Coating sub-meter", "Building services"),
    thing(ids.packMeter, "Packaging sub-meter", "Building services"),
    thing(ids.bldgMeter, "Building services sub-meter", "Building services"),
    thing(ids.utilMeter, "Utilities sub-meter", "Building services"),
    thing(ids.ems, "Environmental monitoring", "Building services"),
    thing(ids.weather, "Rooftop weather station", "Building services"),
  ];
}

export type { KestrelIds };
export { kestrelThings, meterRow, resolveKestrelIds };
