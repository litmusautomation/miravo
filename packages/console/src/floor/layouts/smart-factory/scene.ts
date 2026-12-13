import { CHILLER_SIDE_RETURN } from "../../geometry/chiller";
import { floorSlabSvg } from "../../geometry/floor-slab";
import type { PipeLayout } from "../../geometry/pipes";
import { RECEIVER_IN, RECEIVER_OUT } from "../../geometry/plant-skids";
import { PUMP_RISER_FOOT, PUMP_SUCTION_FACE } from "../../geometry/pump";
import { boxCorners, corners, fitProjection, lineOnTop } from "../../kit/iso";
import type { Kit } from "../../kit/kit";
import type { Plan, RobotSpec, Vec3 } from "../../kit/types";

export const WIDTH = 1000;
export const HEIGHT = 470;

export const BENCH: Plan = { x: -318, y: -32, w: 540, d: 96, r: 8 };
export const UTIL: Plan = { x: -262, y: -176, w: 410, d: 92, r: 8 };
export const SHIFT: Vec3 = [60, -90, 0];
const UTIL_AT: Plan = { ...UTIL, x: UTIL.x + SHIFT[0], y: UTIL.y + SHIFT[1] };
export const FLOOR: Plan = { x: -338, y: -286, w: 660, d: 368, r: 16 };

export const P = fitProjection(
  [
    ...boxCorners(FLOOR, -21, -14),
    ...boxCorners(BENCH, -14, 0),
    ...boxCorners(UTIL_AT, -14, 0),
    [-288, -12, 122],
    [0, 15, 134],
    [-200 + SHIFT[0], -150 + SHIFT[1], 60],
  ],
  WIDTH,
  HEIGHT,
  { pad: 26, azimuth: 60 },
);

export const ROBOTS: readonly RobotSpec[] = [
  {
    id: "1",
    base: [-205, -12],
    shoulder: 20,
    L1: 38,
    L2: 34,
    tool: 9,
    pick: [-244.5, 29, 29],
    place: [-166, 15, 29],
    home: [-206, 8, 52],
    part: [7, 10, 5],
    nestSel: "[data-nest]",
    tuck: 12,
    late: -182,
  },
  {
    id: "2",
    pack: true,
    vacuum: true,
    base: [198, -12],
    shoulder: 20,
    L1: 30,
    L2: 28,
    tool: 24,
    pick: [176.8, 15, 24.6],
    home: [194, 6, 44],
    part: [7, 10, 3.6],
    tuck: 0,
  },
];

export const PUMP_LOCAL: Vec3 = [94, -130, 0];
export const PUMP_AT: Vec3 = [-84, -130, 0];
export const PUMP_SCALE = 0.5625;
export const COMP_LOCAL: Vec3 = [-68, -128, 0];
export const COMP_AT: Vec3 = [22, -128, 0];
export const RECEIVER_AT: Vec3 = [104, -100, 0];
export const RECEIVER_SCALE = 0.8;

const COMP_OUT: Vec3 = [COMP_AT[0] + SHIFT[0] - 42, COMP_AT[1] + SHIFT[1] + 14, 24];
const receiverPort = ([x, y, z]: Vec3): Vec3 => [
  RECEIVER_AT[0] + SHIFT[0] + x * RECEIVER_SCALE,
  RECEIVER_AT[1] + SHIFT[1] + y * RECEIVER_SCALE,
  z * RECEIVER_SCALE,
];
const AIR_IN = receiverPort(RECEIVER_IN);
const AIR_OUT = receiverPort(RECEIVER_OUT);

const pumpPort = (p: Vec3): Vec3 => [
  PUMP_AT[0] + SHIFT[0] + (p[0] - PUMP_LOCAL[0]) * PUMP_SCALE,
  PUMP_AT[1] + SHIFT[1] + (p[1] - PUMP_LOCAL[1]) * PUMP_SCALE,
  p[2] * PUMP_SCALE,
];
const SUCTION = pumpPort(PUMP_SUCTION_FACE);
const RISER = pumpPort(PUMP_RISER_FOOT);
const Z = 2.2;
const SUPPLY_Y = -182;
const RETURN_Y = -176.5;
const CNC_SUPPLY_X = -268;
const CNC_RETURN_X = -256;
const CHILLER_RETURN: Vec3 = [
  CHILLER_SIDE_RETURN[0] + SHIFT[0],
  CHILLER_SIDE_RETURN[1] + SHIFT[1],
  CHILLER_SIDE_RETURN[2],
];
const SUCTION_X = SUCTION[0] + 8;

export const PIPE_LAYOUT: PipeLayout = {
  z: Z,
  flowAloftBeforeY: -174,
  routes: [
    {
      id: "supply",
      medium: "coolant",
      r: 1.8,
      pts: [
        [-176, -188.4, 40],
        [-176, -182, 40],
        [-176, SUPPLY_Y, Z],
        [CNC_SUPPLY_X, SUPPLY_Y, Z],
        [CNC_SUPPLY_X, -22, Z],
      ],
    },
    {
      id: "return",
      medium: "coolant",
      r: 1.8,
      reverse: true,
      pts: [
        SUCTION,
        [SUCTION_X, SUCTION[1], SUCTION[2]],
        [SUCTION_X, SUCTION[1], Z],
        [SUCTION_X, RETURN_Y, Z],
        [CNC_RETURN_X, RETURN_Y, Z],
        [CNC_RETURN_X, -22, Z],
      ],
    },
    {
      id: "discharge",
      medium: "coolant",
      r: 1.8,
      pts: [RISER, [RISER[0], RISER[1], CHILLER_RETURN[2]], CHILLER_RETURN],
    },
    {
      id: "air-charge",
      medium: "air",
      r: 1.2,
      pts: [
        COMP_OUT,
        [COMP_OUT[0], AIR_IN[1], COMP_OUT[2]],
        [86, AIR_IN[1], COMP_OUT[2]],
        [86, AIR_IN[1], AIR_IN[2]],
        AIR_IN,
      ],
    },
    {
      id: "air",
      medium: "air",
      r: 1.2,
      pts: [
        AIR_OUT,
        [AIR_OUT[0], -214, AIR_OUT[2]],
        [200, -214, AIR_OUT[2]],
        [200, -214, Z],
        [200, -178, Z],
        [70, -178, Z],
        [70, -24, Z],
      ],
    },
  ],
  posts: [
    [-236, SUPPLY_Y, 1.8],
    [CNC_SUPPLY_X, -130, 1.8],
    [CNC_SUPPLY_X, -80, 1.8],
    [CNC_RETURN_X, -110, 1.8],
    [CNC_RETURN_X, -60, 1.8],
    [-110, RETURN_Y, 1.8],
    [-40, RETURN_Y, 1.8],
    [70, -150, 1.2],
    [70, -106, 1.2],
    [70, -62, 1.2],
  ],
};

export function floorSvg(K: Kit): string {
  const { L, screws } = K;
  const out = [floorSlabSvg(K, FLOOR)];
  const x0 = FLOOR.x + 6;
  const x1 = FLOOR.x + FLOOR.w - 6;
  out.push(
    L([-150, -146.6, -106, -102.6].map((y) => lineOnTop([x0, y], [x1, y], -14, P)).join(""), {
      className: "sf-aisle",
    }),
  );
  const grid: string[] = [];
  for (let x = FLOOR.x + 40; x < FLOOR.x + FLOOR.w - 20; x += 40)
    grid.push(lineOnTop([x, FLOOR.y + 6], [x, FLOOR.y + FLOOR.d - 6], -14, P));
  out.push(L(grid.join(""), { className: "sf-joint" }));
  out.push(screws(corners(FLOOR, 12), -14));
  return out.join("");
}
