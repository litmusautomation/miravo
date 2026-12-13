import { GEN_AIR_FACE, GEN_FUEL_FACE } from "../../geometry/genset";
import { PUMP_DISCHARGE_TOP, PUMP_SUCTION_FACE } from "../../geometry/pump";
import type { TankSpec } from "../../geometry/tank";
import { boxCorners, fitProjection } from "../../kit/iso";
import type { Plan, Vec3 } from "../../kit/types";
import { type Stage, stageOrder } from "../stages";

export const WIDTH = 1000;
export const HEIGHT = 620;

export const POWER: Plan = { x: -500, y: -395, w: 810, d: 189, r: 8 };
export const PLANT: Plan = { x: -380, y: -120, w: 680, d: 180, r: 8 };
export const FLOOR: Plan = { x: -520, y: -415, w: 850, d: 495, r: 16 };

export const P = fitProjection(
  [...boxCorners(FLOOR, -21, -14), ...boxCorners(POWER, -14, 140), ...boxCorners(PLANT, -14, 100)],
  WIDTH,
  HEIGHT,
  { pad: 22, azimuth: 60 },
);

const GEN_Y = -300;
export const GENS: readonly (readonly [number, number])[] = [
  [-268, GEN_Y],
  [-108, GEN_Y],
  [52, GEN_Y],
];
const place = (c: readonly [number, number], p: Vec3): Vec3 => [c[0] + p[0], c[1] + p[1], p[2]];
export const genFuel = (i: number): Vec3 => place(GENS[i] ?? [0, 0], GEN_FUEL_FACE);
export const genAir = (i: number): Vec3 => place(GENS[i] ?? [0, 0], GEN_AIR_FACE);
export const BACK_WALL: Plan = { x: -340, y: -338, w: 470, d: 4, r: 0 };
export const BACK_WALL_H = 62;

export const BULK_AT: readonly [number, number] = [-434, -340];
export const BULK: TankSpec = {
  r: 32,
  h: 104,
  nozzles: [{ angle: 90, z: 14, r: 2, role: "outlet" }],
};
export const BUND: Plan = { x: -486, y: -392, w: 104, d: 104, r: 0 };
export const DAY_AT: readonly [number, number] = [-434, -232];
export const DAY: TankSpec = {
  r: 17,
  h: 62,
  windowX: 8,
  panelX: -26,
  nozzles: [
    { angle: 270, z: 14, r: 2, role: "inlet" },
    { angle: 0, z: 7, r: 2, role: "outlet" },
  ],
};
export const VALVE_X = DAY_AT[0];
export const VALVE_Y0 = -284;
export const XFER_Z = 14;

export const LINEUP: Plan = { x: 132, y: -330, w: 48, d: 25, r: 1 };
export const HALL: Plan = { x: 204, y: -395, w: 104, d: 145, r: 2 };
export const VENT_AT: readonly [number, number] = [293, HALL.y + HALL.d];
export const HALL_SUPPLY_X = 240;
export const HALL_RETURN_X = 265;
export const SUPPLY_Z = 40;

export const CHILLER_LOCAL: Vec3 = [-202, -135, 0];
export const CHILLERS: readonly (readonly [number, number])[] = [
  [-65, -62],
  [-169, -62],
];
export const CHILLER_IN: Vec3 = [-34, 36.6, 40];
export const CHILLER_OUT: Vec3 = [-20, 36.6, 40];
export const PUMP_LOCAL: Vec3 = [94, -130, 0];
export const PUMP_SCALE = 0.8;
export const PUMPS: readonly (readonly [number, number])[] = [
  [47, 36],
  [157, 36],
];
const scaled = (p: Vec3): Vec3 => [
  (p[0] - PUMP_LOCAL[0]) * PUMP_SCALE,
  (p[1] - PUMP_LOCAL[1]) * PUMP_SCALE,
  p[2] * PUMP_SCALE,
];
export const SUCTION_FACE: Vec3 = scaled(PUMP_SUCTION_FACE);
export const DISCHARGE_TOP: Vec3 = scaled(PUMP_DISCHARGE_TOP);

export const TRENCH: readonly Plan[] = [
  { x: -318, y: -262, w: 462, d: 8, r: 0 },
  ...GENS.map(([x]): Plan => ({ x: x - 48, y: -290, w: 6, d: 32, r: 0 })),
  { x: 137, y: -308, w: 6, d: 54, r: 0 },
];

export const RECEIVER_AT = [-336, 34] as const;
export const COMPRESSOR_LOCAL: Vec3 = [-67, -132, 0];
export const COMPRESSOR_AT: readonly [number, number] = [-292, -62];
export const COMPRESSOR_OUT: Vec3 = [-110, -114, 24];

const STAGES: readonly Stage[] = [
  ...GENS.map((c, i) => ({ key: `gen${i}`, at: c, h: 126 })),
  { key: "bund-back", at: [BULK_AT[0], BUND.y + 2], h: 12 },
  { key: "bulk", at: BULK_AT, h: BULK.h + 12 },
  { key: "bund-front", at: [BULK_AT[0], BUND.y + BUND.d - 2], h: 12 },
  { key: "valve", at: [VALVE_X, VALVE_Y0 + 7], h: 30 },
  { key: "day", at: DAY_AT, h: DAY.h + 12 },
  { key: "vent", at: [VENT_AT[0], VENT_AT[1] + 6], h: 50 },
  { key: "lineup", at: [LINEUP.x + LINEUP.w / 2, LINEUP.y + LINEUP.d / 2], h: 62 },
  { key: "hall", at: [HALL.x + HALL.w / 2, HALL.y + HALL.d / 2], h: 76 },
  ...CHILLERS.map((c, i) => ({ key: `chiller${i}`, at: c, h: 56 })),
  ...PUMPS.map((c, i) => ({ key: `pump${i}`, at: c, h: 45 * PUMP_SCALE })),
  { key: "compressor", at: COMPRESSOR_AT, h: 46 },
  { key: "receiver", at: RECEIVER_AT, h: 63 },
];

const staged = stageOrder(STAGES, P);
export const ORDER: readonly Stage[] = staged.order;
export const SLOT_DEPTHS: readonly number[] = staged.slotDepths;
export const PIPE_DEPTH = staged.depth;
