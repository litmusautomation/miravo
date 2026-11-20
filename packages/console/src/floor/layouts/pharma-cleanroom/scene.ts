import { ahuPorts } from "../../geometry/ahu";
import { CORRIDOR_D, ROOM_D, type RoomSpec, TERMINAL_Z } from "../../geometry/cleanroom";
import { PUMP_DISCHARGE_TOP, PUMP_SUCTION_FACE } from "../../geometry/pump";
import { RTU_SUPPLY } from "../../geometry/rtu";
import type { TankSpec } from "../../geometry/tank";
import { boxCorners, fitProjection } from "../../kit/iso";
import type { Plan, Vec3 } from "../../kit/types";
import { type Stage, stageOrder } from "../stages";

export const WIDTH = 1000;
export const HEIGHT = 620;

export const ROOMS: readonly RoomSpec[] = [
  { kind: "gowning", x0: -330, x1: -260, terminals: [-295], entry: "south" },
  { kind: "grade-d", x0: -260, x1: -120, terminals: [-196, -158], entry: "west" },
  { kind: "grade-c", x0: -120, x1: 0, terminals: [-90, -35], entry: "west" },
  { kind: "grade-b", x0: 0, x1: 110, terminals: [30, 80], entry: "west" },
];
export const SUITE: Plan = { x: -342, y: -10, w: 464, d: ROOM_D + CORRIDOR_D + 10, r: 8 };
export const MEZZ: Plan = { x: -336, y: -64, w: 452, d: 60, r: 2 };
export const DECK_Z = 49;
export const YARD: Plan = { x: -342, y: -400, w: 530, d: 250, r: 8 };
export const FLOOR: Plan = { x: -362, y: -425, w: 570, d: 595, r: 16 };

export const P = fitProjection(
  [
    ...boxCorners(FLOOR, -21, -14),
    ...boxCorners(SUITE, -14, 60),
    ...boxCorners(MEZZ, -14, 120),
    ...boxCorners(YARD, -14, 110),
  ],
  WIDTH,
  HEIGHT,
  { pad: 22, azimuth: 60 },
);

const AHU_Y = -36;
export const ahuLen = (r: RoomSpec): number => Math.min(r.x1 - r.x0 - 14, 120);
export const ahuAt = (r: RoomSpec): Vec3 => [(r.x0 + r.x1) / 2, AHU_Y, DECK_Z];
export const ahuWorld = (r: RoomSpec) => {
  const [cx, cy, cz] = ahuAt(r);
  const local = ahuPorts(ahuLen(r));
  const w = (p: Vec3): Vec3 => [cx + p[0], cy + p[1], cz + p[2]];
  return {
    intake: w(local.intake),
    chwSupply: w(local.chwSupply),
    chwReturn: w(local.chwReturn),
    steam: w(local.steam),
    discharge: w(local.discharge),
  };
};

export const CHILLER_LOCAL: Vec3 = [-202, -135, 0];
export const CHILLERS: readonly (readonly [number, number])[] = [
  [-192, -366],
  [-296, -366],
];
export const CHILLER_IN: Vec3 = [-34, 36.6, 40];
export const CHILLER_OUT: Vec3 = [-20, 36.6, 40];

export const PUMP_LOCAL: Vec3 = [94, -130, 0];
export const PUMP_SCALE = 0.8;
export const PUMPS: readonly (readonly [number, number])[] = [
  [-80, -280],
  [30, -280],
];
const scaled = (p: Vec3): Vec3 => [
  (p[0] - PUMP_LOCAL[0]) * PUMP_SCALE,
  (p[1] - PUMP_LOCAL[1]) * PUMP_SCALE,
  p[2] * PUMP_SCALE,
];
export const SUCTION_FACE: Vec3 = scaled(PUMP_SUCTION_FACE);
export const DISCHARGE_TOP: Vec3 = scaled(PUMP_DISCHARGE_TOP);

export const BUFFER_AT: readonly [number, number] = [120, -360];
export const BUFFER: TankSpec = {
  r: 20,
  h: 58,
  windowX: 5,
  nozzles: [
    { angle: 0, z: 0, r: 2.6, role: "inlet", roof: [-10, -5] },
    { angle: 180, z: SUCTION_FACE[2], r: 2.6, role: "outlet" },
  ],
};

export const STEAM_AT: readonly [number, number] = [-38, -360];
export const STEAM_SCALE = 0.72;

export const RTUS: readonly (readonly [number, number])[] = [
  [128, -250],
  [-195, -246],
];

const STAGES: readonly Stage[] = [
  ...ROOMS.map((r) => ({
    key: `ahu-${r.kind}`,
    at: [ahuAt(r)[0], AHU_Y] as const,
    h: DECK_Z + 34,
  })),
  // ranked at the back wall, under the terminals: the supply ducts over the wall and down onto the
  // terminals draw after the room they serve
  ...ROOMS.map((r) => ({ key: r.kind, at: [(r.x0 + r.x1) / 2, 0] as const, h: TERMINAL_Z })),
  ...CHILLERS.map((c, i) => ({ key: `chiller${i}`, at: c, h: 56 })),
  ...PUMPS.map((c, i) => ({ key: `pump${i}`, at: c, h: 45 * PUMP_SCALE })),
  ...RTUS.map((c, i) => ({
    key: `rtu${i}`,
    at: [c[0] + RTU_SUPPLY[0], c[1] + RTU_SUPPLY[1]] as const,
    h: 40,
  })),
  { key: "buffer", at: BUFFER_AT, h: BUFFER.h + 10 },
  { key: "steam", at: STEAM_AT, h: 60 },
];

const staged = stageOrder(STAGES, P);
export const ORDER: readonly Stage[] = staged.order;
export const SLOT_DEPTHS: readonly number[] = staged.slotDepths;
export const PIPE_DEPTH = staged.depth;
