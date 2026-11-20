import { type BuildingSpec, STOREY } from "../../geometry/building";
import { PUMP_DISCHARGE_TOP, PUMP_SUCTION_FACE } from "../../geometry/pump";
import { SUB_WALL } from "../../geometry/substation";
import type { TankSpec } from "../../geometry/tank";
import { boxCorners, fitProjection } from "../../kit/iso";
import type { Plan, Vec3 } from "../../kit/types";
import { type Stage, stageOrder } from "../stages";

export const WIDTH = 1000;
export const HEIGHT = 620;

export const PLANT: Plan = { x: -380, y: -360, w: 305, d: 315, r: 8 };
export const PUMPHOUSE: Plan = { x: -60, y: -300, w: 240, d: 150, r: 8 };
export const STREET: Plan = { x: -380, y: -15, w: 620, d: 200, r: 8 };
export const FLOOR: Plan = { x: -400, y: -380, w: 660, d: 585, r: 16 };

export const P = fitProjection(
  [
    ...boxCorners(FLOOR, -21, -14),
    ...boxCorners(PLANT, -14, 120),
    ...boxCorners(PUMPHOUSE, -14, 90),
    ...boxCorners(STREET, -14, 110),
  ],
  WIDTH,
  HEIGHT,
  { pad: 22, azimuth: 60 },
);

export const BOILERS: readonly (readonly [number, number])[] = [
  [-262, -335],
  [-262, -245],
  [-262, -155],
];
export const ACCUMULATOR_AT: readonly [number, number] = [-120, -255];
export const ACCUMULATOR: TankSpec = {
  r: 34,
  h: 118,
  windowX: 6,
  panelX: 40,
  nozzles: [
    { angle: 180, z: 80, r: 3.4, role: "inlet" },
    { angle: 0, z: 80, r: 3.4, role: "outlet" },
  ],
};

export const PUMP_LOCAL: Vec3 = [94, -130, 0];
export interface PumpSite {
  readonly c: readonly [number, number];
  readonly scale: number;
}
export const PUMPS = {
  primaryA: { c: [-255, -78], scale: 1 },
  primaryB: { c: [-130, -78], scale: 1 },
  networkA: { c: [0, -190], scale: 1.15 },
  networkB: { c: [135, -190], scale: 1.15 },
} as const satisfies Record<string, PumpSite>;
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

interface Site {
  readonly key: "hospital" | "university" | "residential" | "office";
  readonly skid: readonly [number, number];
  readonly building: BuildingSpec;
}
export const SKID_Y = 104;
const SKID_EAST = 18;
const site = (key: Site["key"], x: number, w: number, d: number, floors: number): Site => ({
  key,
  skid: [x + w / 2 - SKID_EAST, SKID_Y],
  building: {
    kind: key,
    plan: { x: x - w / 2, y: SKID_Y - SUB_WALL - d, w, d, r: 2 },
    floors,
  },
});
export const SITES: readonly Site[] = [
  site("hospital", 150, 112, 62, 4),
  site("university", -5, 120, 64, 3),
  site("residential", -158, 68, 56, 5),
  site("office", -300, 92, 58, 4),
];

const STAGES: readonly Stage[] = [
  ...BOILERS.map((c, i) => ({ key: `boiler${i}`, at: c, h: 60 })),
  { key: "accumulator", at: ACCUMULATOR_AT, h: ACCUMULATOR.h + 12 },
  ...Object.entries(PUMPS).map(([key, p]) => ({ key, at: p.c, h: 45 })),
  ...SITES.flatMap((s) => [
    {
      key: `${s.key}-building`,
      at: [
        s.building.plan.x + s.building.plan.w / 2,
        s.building.plan.y + s.building.plan.d / 2,
      ] as const,
      h: s.building.floors * STOREY + 4,
    },
    { key: s.key, at: s.skid, h: 40 },
  ]),
];

const staged = stageOrder(STAGES, P);
export const ORDER: readonly Stage[] = staged.order;
export const SLOT_DEPTHS: readonly number[] = staged.slotDepths;
export const PIPE_DEPTH = staged.depth;
