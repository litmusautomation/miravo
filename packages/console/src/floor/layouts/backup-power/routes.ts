import { HALL_ENTRY_PLATE } from "../../geometry/datahall";
import { GEN_AIR_R, GEN_FUEL_R } from "../../geometry/genset";
import type { PipeLayout, PipePost, PipeRoute } from "../../geometry/pipes";
import { RECEIVER_IN, RECEIVER_OUT } from "../../geometry/plant-skids";
import { FILL_VALVE_LENGTH } from "../../geometry/power-yard";
import { tankPort } from "../../geometry/tank";
import type { Vec3 } from "../../kit/types";
import {
  BULK,
  BULK_AT,
  CHILLER_IN,
  CHILLER_OUT,
  CHILLERS,
  COMPRESSOR_AT,
  COMPRESSOR_LOCAL,
  COMPRESSOR_OUT,
  DAY,
  DAY_AT,
  DISCHARGE_TOP,
  genAir,
  genFuel,
  HALL,
  HALL_RETURN_X,
  HALL_SUPPLY_X,
  PLANT,
  POWER,
  PUMPS,
  RECEIVER_AT,
  SUCTION_FACE,
  SUPPLY_Z,
  VALVE_X,
  VALVE_Y0,
  XFER_Z,
} from "./scene";

const plus = (c: readonly [number, number], p: Vec3): Vec3 => [c[0] + p[0], c[1] + p[1], p[2]];
const at = (p: Vec3, x: number | null, y: number | null, z: number | null): Vec3 => [
  x ?? p[0],
  y ?? p[1],
  z ?? p[2],
];
const nozzle = (spec: typeof BULK, c: readonly [number, number], i: number): Vec3 => {
  const n = spec.nozzles[i];
  return n ? plus(c, tankPort(spec, n)) : [0, 0, 0];
};

const FUEL_Z = 6;
const bulkOut = nozzle(BULK, BULK_AT, 0);
const dayIn = nozzle(DAY, DAY_AT, 0);
const dayOut = nozzle(DAY, DAY_AT, 1);
const HDR_Y = dayOut[1];
const [fuelA, fuelB, fuelC] = [0, 1, 2].map(genFuel) as [Vec3, Vec3, Vec3];
const [airA, airB, airC] = [0, 1, 2].map(genAir) as [Vec3, Vec3, Vec3];
const valveEnd = VALVE_Y0 + FILL_VALVE_LENGTH;

const AIR_LANE_X = -366;
const AIR_Y = -250;
const AIR_Z = airA[2];
const receiverIn = plus(RECEIVER_AT, RECEIVER_IN);
const receiverOut = plus(RECEIVER_AT, RECEIVER_OUT);
const compressorOut: Vec3 = [
  COMPRESSOR_AT[0] + COMPRESSOR_OUT[0] - COMPRESSOR_LOCAL[0],
  COMPRESSOR_AT[1] + COMPRESSOR_OUT[1] - COMPRESSOR_LOCAL[1],
  COMPRESSOR_OUT[2],
];
const airStep = receiverOut[1] - 16;

const [chillerA = [0, 0], chillerB = [0, 0]] = CHILLERS;
const [duty = [0, 0], standby = [0, 0]] = PUMPS;
const riser = (c: readonly [number, number]): Vec3 => plus(c, DISCHARGE_TOP);
const face = (c: readonly [number, number]): Vec3 => plus(c, SUCTION_FACE);
const chIn = (c: readonly [number, number]): Vec3 => plus(c, CHILLER_IN);
const chOut = (c: readonly [number, number]): Vec3 => plus(c, CHILLER_OUT);
const SUCTION_Z = face(duty)[2];
const IN_Y = chillerA[1] + 61;
const IN_Z = 72;
const OUT_Y = chillerA[1] + 48;
const OUT_Z = 84;
const TEE_Y = duty[1] - 34;
const SUCTION_X = face(standby)[0] + 13;
const DUTY_TURN_X = face(duty)[0] + 8;
const BLIND = 6;
const SUPPLY_DROP_X = chOut(chillerA)[0] + 40;
const WALL_Y = HALL.y + HALL.d + HALL_ENTRY_PLATE;

const ROUTES: readonly PipeRoute[] = [
  { id: "xfer:a", medium: "fuel", r: GEN_FUEL_R, pts: [bulkOut, [VALVE_X, VALVE_Y0, XFER_Z]] },
  { id: "xfer:b", medium: "fuel", r: GEN_FUEL_R, pts: [[VALVE_X, valveEnd, XFER_Z], dayIn] },
  {
    id: "fuel:all",
    medium: "fuel",
    r: GEN_FUEL_R,
    pts: [dayOut, [fuelA[0], HDR_Y, FUEL_Z]],
  },
  {
    id: "fuel:bc",
    medium: "fuel",
    r: GEN_FUEL_R,
    pts: [
      [fuelA[0], HDR_Y, FUEL_Z],
      [fuelB[0], HDR_Y, FUEL_Z],
    ],
  },
  {
    id: "fuel:c",
    medium: "fuel",
    r: GEN_FUEL_R,
    pts: [[fuelB[0], HDR_Y, FUEL_Z], [fuelC[0], HDR_Y, FUEL_Z], fuelC],
  },
  { id: "fuel:a", medium: "fuel", r: GEN_FUEL_R, pts: [[fuelA[0], HDR_Y, FUEL_Z], fuelA] },
  { id: "fuel:b", medium: "fuel", r: GEN_FUEL_R, pts: [[fuelB[0], HDR_Y, FUEL_Z], fuelB] },
  // start air, drawn before the fuel branches it crosses
  {
    id: "air:charge",
    medium: "air",
    r: GEN_AIR_R,
    pts: [
      compressorOut,
      at(compressorOut, null, -20, null),
      at(compressorOut, null, -20, receiverIn[2]),
      at(receiverIn, compressorOut[0], null, null),
      receiverIn,
    ],
  },
  {
    id: "air:main",
    medium: "air",
    r: GEN_AIR_R,
    bend: 8,
    pts: [
      receiverOut,
      at(receiverOut, null, airStep, null),
      [AIR_LANE_X, airStep, receiverOut[2]],
      [AIR_LANE_X, airStep, AIR_Z],
      [AIR_LANE_X, AIR_Y, AIR_Z],
      [airA[0], AIR_Y, AIR_Z],
    ],
  },
  {
    id: "air:bc",
    medium: "air",
    r: GEN_AIR_R,
    pts: [
      [airA[0], AIR_Y, AIR_Z],
      [airB[0], AIR_Y, AIR_Z],
    ],
  },
  {
    id: "air:c",
    medium: "air",
    r: GEN_AIR_R,
    pts: [[airB[0], AIR_Y, AIR_Z], [airC[0], AIR_Y, AIR_Z], airC],
  },
  { id: "air:a", medium: "air", r: GEN_AIR_R, pts: [[airA[0], AIR_Y, AIR_Z], airA] },
  { id: "air:b", medium: "air", r: GEN_AIR_R, pts: [[airB[0], AIR_Y, AIR_Z], airB] },
  {
    id: "suction",
    medium: "coolantret",
    r: 2.6,
    pts: [
      [HALL_RETURN_X, WALL_Y, SUCTION_Z],
      [HALL_RETURN_X, TEE_Y, SUCTION_Z],
      [SUCTION_X, TEE_Y, SUCTION_Z],
    ],
  },
  {
    id: "suction:standby",
    medium: "coolantret",
    r: 2.6,
    pts: [[SUCTION_X, TEE_Y, SUCTION_Z], at(face(standby), SUCTION_X, null, null), face(standby)],
  },
  {
    id: "suction:duty",
    medium: "coolantret",
    r: 2.6,
    pts: [
      [SUCTION_X, TEE_Y, SUCTION_Z],
      [DUTY_TURN_X, TEE_Y, SUCTION_Z],
      at(face(duty), DUTY_TURN_X, null, null),
      face(duty),
    ],
  },
  ...(
    [
      ["a", chillerA],
      ["b", chillerB],
    ] as const
  ).map(
    ([key, c]): PipeRoute => ({
      id: `out:${key}`,
      medium: "coolant",
      r: 2.2,
      pts: [chOut(c), at(chOut(c), null, OUT_Y, null), at(chOut(c), null, OUT_Y, OUT_Z)],
    }),
  ),
  {
    id: "chws:b",
    medium: "coolant",
    r: 2.6,
    blind: [true, false],
    pts: [
      [chOut(chillerB)[0] - BLIND, OUT_Y, OUT_Z],
      [chOut(chillerA)[0], OUT_Y, OUT_Z],
    ],
  },
  {
    id: "chws",
    medium: "coolant",
    r: 2.6,
    pts: [
      [chOut(chillerA)[0], OUT_Y, OUT_Z],
      [SUPPLY_DROP_X, OUT_Y, OUT_Z],
      [SUPPLY_DROP_X, OUT_Y, SUPPLY_Z],
      [HALL_SUPPLY_X, OUT_Y, SUPPLY_Z],
      [HALL_SUPPLY_X, WALL_Y, SUPPLY_Z],
    ],
  },
  ...(
    [
      ["duty", duty],
      ["standby", standby],
    ] as const
  ).map(
    ([key, c]): PipeRoute => ({
      id: `discharge:${key}`,
      medium: "coolantret",
      r: 2.6,
      fromStub: true,
      pts: [riser(c), at(riser(c), null, null, IN_Z), at(riser(c), null, IN_Y, IN_Z)],
    }),
  ),
  {
    id: "header:standby",
    medium: "coolantret",
    r: 2.6,
    blind: [true, false],
    pts: [
      [riser(standby)[0] + BLIND, IN_Y, IN_Z],
      [riser(duty)[0], IN_Y, IN_Z],
    ],
  },
  {
    id: "header",
    medium: "coolantret",
    r: 2.6,
    pts: [
      [riser(duty)[0], IN_Y, IN_Z],
      [chIn(chillerA)[0], IN_Y, IN_Z],
    ],
  },
  {
    id: "header:b",
    medium: "coolantret",
    r: 2.6,
    blind: [false, true],
    pts: [
      [chIn(chillerA)[0], IN_Y, IN_Z],
      [chIn(chillerB)[0] - BLIND, IN_Y, IN_Z],
    ],
  },
  ...(
    [
      ["a", chillerA],
      ["b", chillerB],
    ] as const
  ).map(
    ([key, c]): PipeRoute => ({
      id: `in:${key}`,
      medium: "coolantret",
      r: 2.2,
      pts: [at(chIn(c), null, IN_Y, IN_Z), at(chIn(c), null, IN_Y, null), chIn(c)],
    }),
  ),
];

const onPlinth = (x: number, y: number): boolean =>
  [POWER, PLANT].some((p) => x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.d);
const post = (x: number, y: number, r: number, z: number): PipePost => [
  x,
  y,
  r,
  z,
  onPlinth(x, y) ? 0 : -14,
];
const POSTS: readonly PipePost[] = [
  ...[-395, -330, -215, -60].map((x) => post(x, HDR_Y, GEN_FUEL_R, FUEL_Z)),
  post(VALVE_X, -294, GEN_FUEL_R, XFER_Z),
  ...[-70, -140, -190, AIR_Y].map((y) => post(AIR_LANE_X, y, GEN_AIR_R, AIR_Z)),
  ...[-300, -155, 10].map((x) => post(x, AIR_Y, GEN_AIR_R, AIR_Z)),
  ...[-225, -150, -90, -35].map((y) => post(HALL_SUPPLY_X, y, 2.6, SUPPLY_Z)),
  ...[-225, -150, -90, -35, 20].map((y) => post(HALL_RETURN_X, y, 2.6, SUCTION_Z)),
  ...[-20, 100, 215].map((x) => post(x, OUT_Y, 2.6, SUPPLY_Z)),
  ...[-150, -20, 130].map((x) => post(x, IN_Y, 2.6, IN_Z)),
];

export const PIPE_LAYOUT: PipeLayout = { z: 10, flanged: true, routes: ROUTES, posts: POSTS };
