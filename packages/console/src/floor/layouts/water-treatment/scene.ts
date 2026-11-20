import type { PipeDepth } from "../../geometry/pipes";
import { PUMP_DISCHARGE_TOP, PUMP_SUCTION_FACE } from "../../geometry/pump";
import type { TankSpec } from "../../geometry/tank";
import { tankPort } from "../../geometry/tank";
import { boxCorners, depthOf, fitProjection } from "../../kit/iso";
import type { Plan, Vec3 } from "../../kit/types";

export const WIDTH = 1000;
export const HEIGHT = 640;

export const INTAKE: Plan = { x: -430, y: -215, w: 235, d: 270, r: 8 };
export const TREATMENT: Plan = { x: -155, y: -215, w: 265, d: 205, r: 8 };
export const SETTLING: Plan = { x: -135, y: 95, w: 250, d: 180, r: 8 };
export const DISTRIBUTION: Plan = { x: -500, y: 95, w: 335, d: 180, r: 8 };
export const FLOOR: Plan = { x: -520, y: -235, w: 650, d: 530, r: 16 };

export const HIGH = 10;

export const BASIN_PIPE_Z = 18;

export const P = fitProjection(
  [
    ...boxCorners(FLOOR, -21, -14),
    ...boxCorners(INTAKE, -14, 92),
    ...boxCorners(TREATMENT, -14, 80),
    ...boxCorners(SETTLING, -14, 92),
    ...boxCorners(DISTRIBUTION, -14, 92),
  ],
  WIDTH,
  HEIGHT,
  { pad: 22, azimuth: 60 },
);

export const TANK_AT = {
  raw: [-322, -150],
  clarifier: [55, 165],
  clearWell: [-207, 195],
} as const;

export const FEED_RUN_X = 100;
export const FEED_X = TANK_AT.clarifier[0];
export const FEED_HIGH = 58;
const CLARIFIER_R = 42.5;
export const FEED_Y =
  TANK_AT.clarifier[1] - Math.sqrt((CLARIFIER_R + 5) ** 2 - (FEED_X - TANK_AT.clarifier[0]) ** 2);
const SPOUT_IN = 22;

const CLEAR_WELL_R = 42;
const WELL_OUT_Z = PUMP_SUCTION_FACE[2];
export const SUCTION_HEADER_Y = 242;
export const SUCTION_HEADER_Z = 5.6;
const SLUDGE_SCALE = 0.68;

export const RAW_INLET_Z = 70;
export const RAW_TANK: TankSpec = {
  r: 52,
  h: 84,
  nozzles: [
    { angle: 0, z: RAW_INLET_Z, r: 3.2, role: "inlet" },
    { angle: 0, z: BASIN_PIPE_Z, r: 3.2, role: "outlet" },
  ],
};
export const CLARIFIER: TankSpec = {
  r: CLARIFIER_R,
  h: 44,
  open: true,
  spout: [FEED_X - TANK_AT.clarifier[0], FEED_Y + SPOUT_IN - TANK_AT.clarifier[1], 50],
  nozzles: [
    { angle: 180, z: 6, r: 3.2, role: "outlet" },
    { angle: 135, z: 22 * SLUDGE_SCALE, r: 2.2 },
  ],
};
export const CLEAR_WELL: TankSpec = {
  r: CLEAR_WELL_R,
  h: 40,
  nozzles: [
    { angle: 0, z: 6, r: 3.2, role: "inlet" },
    {
      angle: 180,
      z: WELL_OUT_Z,
      r: 3.4,
      role: "outlet",
    },
  ],
};

export const TO_MIX_Y = -180;
export const MIX_OUT_Y = -140;
export type WallPort = readonly [x: number, y: number, z: number, dir: 1, r: number];
export const AERATION = {
  key: "aeration",
  plan: { x: -145, y: -205, w: 130, d: 100, r: 3 } as Plan,
  h: 30,
  wall: 5,
  waterZ: 24,
  diffusers: true,
  ports: [[-15, TO_MIX_Y, BASIN_PIPE_Z, 1, 3.2]] as readonly WallPort[],
} as const;
export const FLASH_MIX = {
  key: "flash",
  plan: { x: -5, y: -195, w: 70, d: 70, r: 3 } as Plan,
  h: 30,
  wall: 5,
  waterZ: 24,
  baffles: 2,
  ports: [[65, MIX_OUT_Y, BASIN_PIPE_Z, 1, 3.2]] as readonly WallPort[],
} as const;
export const portFace = ([x, y, z]: WallPort): Vec3 => [x + 1.6, y, z];
export const MIXER = { half: 30, rimZ: 30, waterZ: 24 } as const;
export const INTAKE_CHANNEL: Plan = { x: -413, y: 10, w: 218, d: 30, r: 2 };
export const SUMP: Plan = { x: -102, y: 230, w: 26, d: 26, r: 2 };
export const TOTE: Plan = { x: 64, y: -72, w: 22, d: 22, r: 1 };
export const OUTFALL: Plan = { x: -494, y: 126, w: 26, d: 28, r: 2 };
export const OUTFALL_LID = 10.8;

export const PUMP_LOCAL: Vec3 = [94, -130, 0];
export const BLOWER_LOCAL: Vec3 = [-68, -128, 0];
export const SUCTION_FACE: Vec3 = [
  PUMP_SUCTION_FACE[0] - PUMP_LOCAL[0],
  PUMP_SUCTION_FACE[1] - PUMP_LOCAL[1],
  PUMP_SUCTION_FACE[2],
];
export const DISCHARGE_TOP: Vec3 = [
  PUMP_DISCHARGE_TOP[0] - PUMP_LOCAL[0],
  PUMP_DISCHARGE_TOP[1] - PUMP_LOCAL[1],
  PUMP_DISCHARGE_TOP[2],
];
export const SUCTION_TURN = 10;
export const RISER_TURN = 6;
export const DROP_BEND = 9;
export const BLOWER_OUTLET: Vec3 = [-110, -113.4, 24];

export interface PumpSite {
  readonly c: readonly [number, number];
  readonly scale: number;
}
export const tankAt = (c: readonly [number, number], spec: TankSpec, i: number): Vec3 => {
  const [x, y, z] = tankPort(spec, spec.nozzles[i] as TankSpec["nozzles"][number]);
  return [c[0] + x, c[1] + y, z];
};
export const clarSludge = tankAt(TANK_AT.clarifier, CLARIFIER, 1);
const SLUDGE_LEG = 8;
const SLUDGE_A = (CLARIFIER.nozzles[1]?.angle ?? 0) * (Math.PI / 180);
export const clarSludgeElbow: Vec3 = [
  clarSludge[0] + Math.cos(SLUDGE_A) * SLUDGE_LEG,
  clarSludge[1] + Math.sin(SLUDGE_A) * SLUDGE_LEG,
  clarSludge[2],
];

export const PUMPS = {
  rawA: { c: [-372, -35], scale: 1 },
  rawB: { c: [-262, -35], scale: 1 },
  dose: { c: [10, -60], scale: 0.55 },
  sludge: {
    c: [clarSludgeElbow[0] - (SUCTION_FACE[0] + SUCTION_TURN) * SLUDGE_SCALE, 243],
    scale: SLUDGE_SCALE,
  },
  distA: { c: [-440, 195], scale: 1 },
  distB: { c: [-325, 195], scale: 1 },
} as const satisfies Record<string, PumpSite>;
export const BLOWER_AT: Vec3 = [-80, -60, 0];
export const MIXER_AT: Vec3 = [30, -160, 0];

interface Stage {
  readonly key: string;
  readonly at: readonly [number, number];
}
const STAGES: readonly Stage[] = [
  { key: "rawTank", at: TANK_AT.raw },
  { key: "rawA", at: PUMPS.rawA.c },
  { key: "rawB", at: PUMPS.rawB.c },
  {
    key: "channel",
    // ranked by its near edge: the suction lines that end in its back wall draw before it
    at: [INTAKE_CHANNEL.x + INTAKE_CHANNEL.w, INTAKE_CHANNEL.y + INTAKE_CHANNEL.d],
  },
  {
    key: "aeration",
    at: [AERATION.plan.x + AERATION.plan.w / 2, AERATION.plan.y + AERATION.plan.d / 2],
  },
  {
    key: "flash",
    at: [FLASH_MIX.plan.x + FLASH_MIX.plan.w / 2, FLASH_MIX.plan.y + FLASH_MIX.plan.d / 2],
  },
  { key: "mixer", at: [MIXER_AT[0], MIXER_AT[1] + 0.5] },
  { key: "blower", at: [BLOWER_AT[0], BLOWER_AT[1]] },
  { key: "dose", at: PUMPS.dose.c },
  { key: "tote", at: [TOTE.x + TOTE.w / 2, TOTE.y + TOTE.d / 2] },
  { key: "clarifier", at: TANK_AT.clarifier },
  { key: "sludge", at: PUMPS.sludge.c },
  { key: "sump", at: [SUMP.x + SUMP.w / 2, SUMP.y + SUMP.d / 2] },
  { key: "clearWell", at: TANK_AT.clearWell },
  { key: "distA", at: PUMPS.distA.c },
  { key: "distB", at: PUMPS.distB.c },
  { key: "outfall", at: [OUTFALL.x + OUTFALL.w / 2, OUTFALL.y + OUTFALL.d / 2] },
];

export const ORDER: readonly Stage[] = [...STAGES].sort(
  (a, b) => depthOf([a.at[0], a.at[1], 0], P) - depthOf([b.at[0], b.at[1], 0], P),
);
export const SLOT_DEPTHS: readonly number[] = ORDER.map((s) => depthOf([s.at[0], s.at[1], 0], P));

const CLARIFIER_RANK = depthOf([TANK_AT.clarifier[0], TANK_AT.clarifier[1], 0], P);
export const PIPE_DEPTH = {
  layer: (p) => {
    let d = depthOf([p[0], p[1], Math.max(0, p[2] - 12)], P);
    const overClarifier =
      p[2] > CLARIFIER.h + 4 &&
      Math.hypot(p[0] - TANK_AT.clarifier[0], p[1] - TANK_AT.clarifier[1]) < CLARIFIER_R + 6;
    if (overClarifier) d = Math.max(d, CLARIFIER_RANK + 0.01);
    return SLOT_DEPTHS.filter((s) => s <= d).length;
  },
  glide: () => true,
} satisfies PipeDepth;
