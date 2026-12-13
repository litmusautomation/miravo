import type { RoomSpec } from "../../geometry/curing";
import { boxCorners, fitProjection } from "../../kit/iso";
import type { Plan, Vec3 } from "../../kit/types";
import { type Stage, stageOrder } from "../stages";

export const WIDTH = 1000;
export const HEIGHT = 620;

export const FLOOR: Plan = { x: -548, y: -352, w: 1172, d: 672, r: 16 };
export const HALL: Plan = { x: -526, y: -332, w: 1006, d: 302, r: 4 };
export const WALL_H = 58;
export const UTIL: Plan = { x: -520, y: 12, w: 498, d: 286, r: 8 };
export const BLDG: Plan = { x: 6, y: 12, w: 474, d: 286, r: 8 };

/** Zone edges along the hall, west to east: blending, coating, curing B, curing A, packaging, dock. */
export const ZONE_X = [-526, -304, -144, 36, 200, 410, 480] as const;
export const ROOM_Y0 = -326;
export const ROOM_Y1 = -78;
export const AISLE_Y = -56;

export const P = fitProjection(
  [
    ...boxCorners(FLOOR, -21, -14),
    ...boxCorners(HALL, 0, WALL_H + 4),
    ...boxCorners(UTIL, -14, 70),
    ...boxCorners({ x: 520, y: 220, w: 30, d: 30, r: 0 }, 0, 120),
    ...boxCorners({ x: 430, y: HALL.y - 6, w: 20, d: 8, r: 0 }, 0, WALL_H + 52),
  ],
  WIDTH,
  HEIGHT,
  { pad: 20, azimuth: 55 },
);

type At = readonly [number, number];

export const BOOTH_AT: At = [-452, -268];
export const KETTLE_AT: At = [-356, -270];
export const MIXERS: readonly At[] = [
  [-484, -104],
  [-394, -104],
];
export const TOTE_PAD: Plan = { x: -406, y: -236, w: 20, d: 32, r: 1 };

export const COATER_AT: At = [-244, -238];
export const FEED_AT: At = [-272, -200];
export const CART_AT: At = [-198, -170];

export const ROOM_B: RoomSpec = {
  x0: ZONE_X[2],
  x1: ZONE_X[3],
  y0: ROOM_Y0,
  y1: ROOM_Y1,
  cols: 7,
  rows: 7,
  door: [-60, -48],
  unit: -90,
};
export const ROOM_A: RoomSpec = {
  x0: ZONE_X[3],
  x1: ZONE_X[4],
  y0: ROOM_Y0,
  y1: ROOM_Y1,
  cols: 7,
  rows: 6,
  door: [80, 92],
  unit: 154,
};
type Span = readonly [number, number];
const mid = (s: Span): number => (s[0] + s[1]) / 2;

/** Rack doorways in the rooms' south walls; racks travel the aisle in front of them. */
export const DOORS: { readonly [k: string]: Span } = {
  inB: [-138, -118],
  outB: [10, 30],
  inA: [114, 134],
  outA: [174, 194],
};
/** Racks waiting for each room and for the cutter, nearest the door first. */
export const QUEUE_B: readonly Vec3[] = [-160, -180, -200, -220].map((x) => [x, AISLE_Y, 0]);
export const QUEUE_A: readonly Vec3[] = [96, 78, 60, 42].map((x) => [x, AISLE_Y, 0]);
export const QUEUE_CUT: readonly Vec3[] = [
  [214, -150, 0],
  [214, -122, 0],
];
export const doorX = (k: string): number => mid(DOORS[k] ?? [0, 0]);
export const TOTE_SLOTS: readonly Vec3[] = [
  [-396, -226, 0],
  [-396, -212, 0],
];

export const CUTTER_AT: At = [264, -196];
export const POUCH_AT: At = [308, -196];
export const CARTONER_AT: At = [354, -196];
export const CASE_AT: At = [398, -196];
export const LINE_Y = -196;
export const DOCK_AT: At = [452, -196];
/**
 * The staging hoist's runway: the case belt runs on past the scanner to its line, the pallets stand
 * in one row under it, and it reaches the loader conveyor that runs out through the dock door at `LOAD_Y`.
 */
export const GANTRY_X = 468;
export const GANTRY_Z = 72;
export const GANTRY_Y: readonly [number, number] = [-232, -66];
export const LOAD_Y = -222;
/** The loader's belt top: the trailer's deck height. */
export const LOAD_Z = 12;
export const PALLETS: readonly At[] = [-132, -114, -96, -78].map((y) => [GANTRY_X, y]);
export const TRAILER: Plan = { x: 492, y: LOAD_Y - 25, w: 122, d: 50, r: 2 };

export const COMPRESSOR_LOCAL: Vec3 = [-67, -132, 0];
export const COMPRESSOR_SCALE = 0.72;
export const COMPRESSORS: readonly At[] = [
  [-450, 70],
  [-340, 70],
];
export const RECEIVER_AT: At = [-238, 66];
export const CHILLER_LOCAL: Vec3 = [-202, -135, 0];
export const CHILLER_SCALE = 0.8;
export const CHILLER_AT: At = [-440, 214];
export const WATER_AT: At = [-230, 214];

export const AHU_AT: At = [96, 72];
export const BOILER_AT: At = [270, 76];
export const BOILER_SCALE = 0.7;
export const METER_X0 = 44;
export const METER_DX = 34;
export const METER_Y = 214;
export const GAS_METER_AT: At = [METER_X0 + 6 * METER_DX, METER_Y];
export const EMS_AT: At = [340, 214];
/** The rooftop weather mast, clamped to the hall's north parapet near its east end. */
export const WEATHER_AT: At = [440, HALL.y - 2];

const STAGES: readonly Stage[] = [
  { key: "booth", at: BOOTH_AT, h: 70 },
  { key: "kettle", at: KETTLE_AT, h: 70 },
  { key: "totes", at: [TOTE_PAD.x + 12, TOTE_PAD.y + 15], h: 20 },
  { key: "queueCut", at: [214, -136], h: 32 },
  ...MIXERS.map((c, i) => ({ key: `mixer${i}`, at: c, h: 76 })),
  { key: "coater", at: COATER_AT, h: 50 },
  { key: "feed", at: FEED_AT, h: 40 },
  { key: "cart", at: CART_AT, h: 40 },
  { key: "roomB", at: [(ROOM_B.x0 + ROOM_B.x1) / 2, ROOM_Y0 + 40], h: 40 },
  { key: "roomA", at: [(ROOM_A.x0 + ROOM_A.x1) / 2, ROOM_Y0 + 40], h: 40 },
  { key: "roomFrontB", at: [(ZONE_X[2] + ZONE_X[3]) / 2, ROOM_Y1 + 2], h: 14 },
  { key: "roomFrontA", at: [(ZONE_X[3] + ZONE_X[4]) / 2, ROOM_Y1 + 2], h: 14 },
  { key: "cutter", at: CUTTER_AT, h: 50 },
  { key: "pouch", at: POUCH_AT, h: 50 },
  { key: "cartoner", at: CARTONER_AT, h: 50 },
  { key: "casePacker", at: CASE_AT, h: 50 },
  { key: "pallets", at: [GANTRY_X, -105], h: 40 },
  { key: "gantryNorth", at: [GANTRY_X, GANTRY_Y[0]], h: GANTRY_Z },
  { key: "dockMovers", at: [GANTRY_X, GANTRY_Y[1]], h: GANTRY_Z },
  { key: "gantry", at: [GANTRY_X + 2, GANTRY_Y[1] + 2], h: GANTRY_Z },
  { key: "loader", at: [GANTRY_X, LOAD_Y], h: 16 },
  { key: "belts", at: [CUTTER_AT[0], LINE_Y - 30], h: 20 },
  { key: "dock", at: DOCK_AT, h: 50 },
  { key: "dockDoor", at: [HALL.x + HALL.w, LOAD_Y], h: 66, band: 1 },
  { key: "trailer", at: [TRAILER.x + TRAILER.w / 2, TRAILER.y + TRAILER.d / 2], h: 60 },
  { key: "movers", at: [0, AISLE_Y + 4], h: 40 },
  { key: "front", at: [0, HALL.y + HALL.d], h: 12, band: 1 },
  ...COMPRESSORS.map((c, i) => ({ key: `compressor${i}`, at: c, h: 46 })),
  { key: "receiver", at: RECEIVER_AT, h: 70 },
  { key: "chiller", at: CHILLER_AT, h: 56 },
  { key: "water", at: WATER_AT, h: 60 },
  { key: "ahu", at: AHU_AT, h: 40 },
  { key: "boiler", at: BOILER_AT, h: 60 },
  { key: "gasMeter", at: GAS_METER_AT, h: 30 },
  ...Array.from({ length: 6 }, (_, i) => ({
    key: `meter${i}`,
    at: [METER_X0 + i * METER_DX, METER_Y] as const,
    h: 44,
  })),
  { key: "ems", at: EMS_AT, h: 44 },
  { key: "weather", at: WEATHER_AT, h: WALL_H + 50 },
];

/** The hall's low front and east walls split the floor: inside paints first, then the walls, then outside. */
const outside = ([x, y]: readonly [number, number, ...number[]]): boolean =>
  y > HALL.y + HALL.d || x > HALL.x + HALL.w;
const staged = stageOrder(
  STAGES.map((s) => (s.band === undefined && outside(s.at) ? { ...s, band: 2 } : s)),
  P,
  (p) => (outside(p) ? 2 : 0),
);
export const ORDER: readonly Stage[] = staged.order;
export const SLOT_DEPTHS: readonly number[] = staged.slotDepths;
export const PIPE_DEPTH = staged.depth;
