import { ahuPlan, ahuPorts } from "../../geometry/ahu";
import { BOILER_RETURN, BOILER_STACK_TOP, BOILER_SUPPLY } from "../../geometry/boiler";
import { XFMR } from "../../geometry/forecourt";
import { PUMP_DISCHARGE_TOP, PUMP_SUCTION_FACE } from "../../geometry/pump";
import { FLOOR_Z, PODIUM, ROOF_Z } from "../../geometry/tower";
import { boxCorners, fitProjection } from "../../kit/iso";
import type { Plan, Vec3 } from "../../kit/types";
import { type Stage, stageOrder } from "../stages";

export const WIDTH = 1000;
export const HEIGHT = 620;

export const TOWER_SITE: Plan = { x: -352, y: -286, w: 652, d: 170, r: 8 };
export const MECH_SITE: Plan = { x: -14, y: -516, w: 314, d: 220, r: 8 };
export const FLOOR: Plan = { x: -374, y: -538, w: 690, d: 444, r: 16 };

export const FLUE_AT: readonly [number, number] = [34, -242];
export const FLUE_TOP = 236;
export const FLUE_R = 6;

export const P = fitProjection(
  [
    ...boxCorners(FLOOR, -21, -14),
    ...boxCorners(TOWER_SITE, -14, 20),
    ...boxCorners(MECH_SITE, -14, 20),
    ...boxCorners(PODIUM, 0, ROOF_Z + 30),
    ...boxCorners({ x: 26, y: -250, w: 16, d: 16, r: 0 }, 0, FLUE_TOP + 8),
  ],
  WIDTH,
  HEIGHT,
  { pad: 22, azimuth: 60 },
);

export const AHU_LEN = 100;
export const AHU_Y = -325;
export const AHU_XS = [70, 205] as const;
export const AHU_PLAN = ahuPlan(AHU_LEN, true);
export const STUB_HALF = 7;

export const CHILLER_LOCAL: Vec3 = [-202, -135, 0];
export const CHILLER_IN: Vec3 = [-34, 36.6, 40];
export const CHILLER_OUT: Vec3 = [-20, 36.6, 40];

export const PUMP_LOCAL: Vec3 = [94, -130, 0];
export const PUMP_SCALES = [0.55, 0.5] as const;
const PUMP_Y = -385;
const MACHINE_Y = -462;

const scaled = (p: Vec3, s: number): Vec3 => [
  (p[0] - PUMP_LOCAL[0]) * s,
  (p[1] - PUMP_LOCAL[1]) * s,
  p[2] * s,
];
const ahuAt = (i: 0 | 1) => {
  const cx = AHU_XS[i];
  const ports = ahuPorts(AHU_LEN, STUB_HALF);
  const w = (p: Vec3): Vec3 => [cx + p[0], AHU_Y + p[1], p[2]];
  return { supply: w(ports.chwSupply), ret: w(ports.chwReturn), discharge: w(ports.discharge) };
};
export const AHU_PORTS = [ahuAt(0), ahuAt(1)] as const;

export const CHILLER_AT: readonly [number, number] = [
  AHU_PORTS[0].supply[0] - CHILLER_OUT[0],
  MACHINE_Y,
];

export const GAS_AT: readonly [number, number] = [-24, -190];
export const BOILER_AT: readonly [number, number] = [FLUE_AT[0] - BOILER_STACK_TOP[0], FLUE_AT[1]];
export const BOILER_SUPPLY_AT: Vec3 = [
  BOILER_AT[0] + BOILER_SUPPLY[0],
  BOILER_AT[1] + BOILER_SUPPLY[1],
  BOILER_SUPPLY[2],
];
export const BOILER_RETURN_AT: Vec3 = [
  BOILER_AT[0] + BOILER_RETURN[0],
  BOILER_AT[1] + BOILER_RETURN[1],
  BOILER_RETURN[2],
];

const pumpOf = (riserX: number, y: number, i: 0 | 1): readonly [number, number] => [
  riserX - scaled(PUMP_DISCHARGE_TOP, PUMP_SCALES[i])[0],
  y,
];
export const PUMPS: readonly (readonly [number, number])[] = [
  pumpOf(CHILLER_AT[0] + CHILLER_IN[0], PUMP_Y, 0),
  pumpOf(BOILER_RETURN_AT[0], -204, 1),
];
const portOf = (i: 0 | 1, port: Vec3): Vec3 => {
  const [px, py] = PUMPS[i] ?? [0, 0];
  const [dx, dy, dz] = scaled(port, PUMP_SCALES[i]);
  return [px + dx, py + dy, dz];
};
export const PUMP_PORTS = [
  { suction: portOf(0, PUMP_SUCTION_FACE), riser: portOf(0, PUMP_DISCHARGE_TOP) },
  { suction: portOf(1, PUMP_SUCTION_FACE), riser: portOf(1, PUMP_DISCHARGE_TOP) },
] as const;

export const GENSET_AT: readonly [number, number] = [190, -150];
export const ELEC_ROOM: Plan = { x: 24, y: -160, w: 56, d: 44, r: 1 };
export const ELEC_H = 40;
export const GEN_PAD: Plan = { x: 108, y: -192, w: 164, d: 72, r: 2 };
export const GEN_WALL_H = 36;
export const GEN_BACK_WALL: Plan = { x: 108, y: -194, w: 164, d: 3, r: 0.3 };
export const GEN_WEST_WALL: Plan = { x: 108, y: -194, w: 3, d: 76, r: 0.3 };
export const GEN_GLAND: Vec3 = [-49, 0, 60.8];
export const GEN_CONDUIT_Z = 72;

export const BOILER_PAD: Plan = { x: 0, y: -272, w: 252, d: 76, r: 2 };
export const BOILER_WALL: Plan = { x: 2, y: -270, w: 250, d: 3, r: 0.3 };
export const BOILER_WALL_H = 34;
export const MECH_BACK_WALL: Plan = { x: -10, y: -512, w: 306, d: 4, r: 0.3 };
export const MECH_WEST_WALL: Plan = { x: -12, y: -512, w: 4, d: 214, r: 0.3 };
export const MECH_WALL_H = 64;

const YARD_STAGES: readonly Stage[] = [
  ...PUMPS.map((c, i) => ({ key: `pump${i}`, at: c, h: 45 * PUMP_SCALES[i as 0 | 1] })),
  { key: "chiller", at: CHILLER_AT, h: 56 },
  { key: "boiler", at: BOILER_AT, h: BOILER_SUPPLY[2] - 8 },
  { key: "flue", at: FLUE_AT, h: FLUE_TOP },
  ...AHU_XS.map((x, i) => ({ key: `ahu${i}`, at: [x, AHU_Y] as const, h: 36 })),
  { key: "xfmr", at: [XFMR.x + XFMR.w / 2, XFMR.y + XFMR.d / 2], h: 36 },
  { key: "genset", at: GENSET_AT, h: 126 },
  {
    key: "elec",
    at: [ELEC_ROOM.x + ELEC_ROOM.w / 2, ELEC_ROOM.y + ELEC_ROOM.d / 2],
    h: ELEC_H + 6,
  },
  { key: "gen-back", at: [GEN_BACK_WALL.x + GEN_BACK_WALL.w / 2, GEN_BACK_WALL.y], h: GEN_WALL_H },
  { key: "gen-west", at: [GEN_WEST_WALL.x, GEN_WEST_WALL.y + GEN_WEST_WALL.d / 2], h: GEN_WALL_H },
];

const staged = stageOrder(YARD_STAGES, P);
export const ORDER: readonly Stage[] = staged.order;

const TOWER_SLOTS = FLOOR_Z.length;
const inTower = ([x, y]: Vec3): boolean => x < 14 && y > -269 && y < -232;
const behindTower = ([x, y]: Vec3): boolean => x < -8 && y < -269;
const onWall = ([x, y]: Vec3): boolean => x < -8 && y < -256.5;
const band = (z: number): number => FLOOR_Z.filter((f, i) => i > 0 && z >= f).length;
export const PIPE_DEPTH = {
  layer: (p: Vec3): number => {
    if (behindTower(p)) return 0;
    if (inTower(p) && p[2] >= ROOF_Z) return TOWER_SLOTS + 1;
    if (inTower(p) && onWall(p)) return WALL_SLOT + band(p[2]);
    return inTower(p) ? 1 + band(p[2]) : TOWER_SLOTS + 1 + staged.depth.layer(p);
  },
  glide: () => true,
};
const SLOT_COUNT = TOWER_SLOTS + 1 + ORDER.length + 1;
export const WALL_SLOT = SLOT_COUNT;
