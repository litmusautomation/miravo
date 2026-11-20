import type { PipeLayout, PipeRoute } from "../../geometry/pipes";
import type { Vec3 } from "../../kit/types";
import type { PumpSite, WallPort } from "./scene";
import {
  AERATION,
  BASIN_PIPE_Z,
  BLOWER_AT,
  BLOWER_LOCAL,
  BLOWER_OUTLET,
  CLARIFIER,
  CLEAR_WELL,
  clarSludge,
  clarSludgeElbow,
  DISCHARGE_TOP,
  DROP_BEND,
  FEED_HIGH,
  FEED_RUN_X,
  FEED_X,
  FEED_Y,
  FLASH_MIX,
  HIGH,
  INTAKE_CHANNEL,
  MIX_OUT_Y,
  OUTFALL,
  OUTFALL_LID,
  PUMPS,
  portFace,
  RAW_INLET_Z,
  RAW_TANK,
  RISER_TURN,
  SETTLING,
  SUCTION_FACE,
  SUCTION_HEADER_Y,
  SUCTION_HEADER_Z,
  SUCTION_TURN,
  SUMP,
  TANK_AT,
  TO_MIX_Y,
  TOTE,
  tankAt,
} from "./scene";

const local = (site: PumpSite, p: Vec3): Vec3 => [
  site.c[0] + p[0] * site.scale,
  site.c[1] + p[1] * site.scale,
  p[2] * site.scale,
];
const suctionOf = (site: PumpSite): readonly [face: Vec3, turn: Vec3] => {
  const face = local(site, SUCTION_FACE);
  return [face, [face[0] + SUCTION_TURN * site.scale, face[1], face[2]]];
};
const riserOf = (site: PumpSite): readonly [top: Vec3, turn: Vec3] => {
  const top = local(site, DISCHARGE_TOP);
  return [
    at(top, null, null, top[2] - 3 * site.scale),
    [top[0], top[1], top[2] + RISER_TURN * site.scale],
  ];
};
const zOn = (r: number) => r + 0.9;
const at = (p: Vec3, x: number | null, y: number | null, z: number | null): Vec3 => [
  x ?? p[0],
  y ?? p[1],
  z ?? p[2],
];

const rawIn = tankAt(TANK_AT.raw, RAW_TANK, 0);
const rawOut = tankAt(TANK_AT.raw, RAW_TANK, 1);
const clarOut = tankAt(TANK_AT.clarifier, CLARIFIER, 0);
const wellIn = tankAt(TANK_AT.clearWell, CLEAR_WELL, 0);
const wellOut = tankAt(TANK_AT.clearWell, CLEAR_WELL, 1);
const spout: Vec3 = [
  TANK_AT.clarifier[0] + (CLARIFIER.spout?.[0] ?? 0),
  TANK_AT.clarifier[1] + (CLARIFIER.spout?.[1] ?? 0),
  CLARIFIER.spout?.[2] ?? 0,
];

const { rawA, rawB, dose, sludge, distA, distB } = PUMPS;
const [sFaceA, sTurnA] = suctionOf(rawA);
const [sFaceB, sTurnB] = suctionOf(rawB);
const [dTopA, dTurnA] = riserOf(rawA);
const [dTopB, dTurnB] = riserOf(rawB);
const [doseFace] = suctionOf(dose);
const [doseTop, doseTurn] = riserOf(dose);
const [sluFace, sluTurn] = suctionOf(sludge);
const [sluTop, sluRise] = riserOf(sludge);
const [dtFaceA, dtTurnA] = suctionOf(distA);
const [dtFaceB] = suctionOf(distB);
const [dtTopA, dtRiseA] = riserOf(distA);
const [dtTopB, dtRiseB] = riserOf(distB);
const blowerOut: Vec3 = [
  BLOWER_AT[0] + BLOWER_OUTLET[0] - BLOWER_LOCAL[0],
  BLOWER_AT[1] + BLOWER_OUTLET[1] - BLOWER_LOCAL[1],
  BLOWER_OUTLET[2],
];

export const AIR_DROP: readonly [number, number] = [blowerOut[0], -128];
export const DOSE_NOZZLE: Vec3 = [doseTop[0], -136, 28];
export const TOTE_OUTLET: readonly [number, number] = [doseFace[1], doseFace[2]];
const TOTE_VALVE_X = TOTE.x - 3.6;

const INTAKE_Z = 5;
const RAW_HEADER_Y = -75;
const RAW_HEADER_Z = RAW_INLET_Z;
const rawTee: Vec3 = [dTurnB[0], RAW_HEADER_Y, RAW_HEADER_Z];
const MAIN_Y = OUTFALL.y + OUTFALL.d / 2;
const MAIN_Z = dtRiseA[2];
export const OUTFALL_PIPE_R = 3.2;
const mainTee: Vec3 = [dtTopA[0], MAIN_Y, MAIN_Z];
const outfallC: Vec3 = [OUTFALL.x + OUTFALL.w / 2, MAIN_Y, MAIN_Z];
const riserBack = (top: Vec3, rise: Vec3): Vec3[] => [top, rise, at(rise, null, MAIN_Y, null)];
const wellTee: Vec3 = [(wellOut[0] + dtFaceB[0]) / 2, wellOut[1], wellOut[2]];
const WELL_JOG_X = -143;
const DOSE_HIGH = doseTurn[2];
const SUMP_C: Vec3 = [SUMP.x + SUMP.w / 2, sludge.c[1], 8];

const ROUTES: readonly PipeRoute[] = [
  {
    id: "suction-a",
    medium: "water",
    r: 3.4,
    pts: [
      sFaceA,
      sTurnA,
      at(sTurnA, null, null, INTAKE_Z),
      at(sTurnA, null, INTAKE_CHANNEL.y, INTAKE_Z),
    ],
  },
  {
    id: "suction-b",
    medium: "water",
    r: 3.4,
    pts: [
      sFaceB,
      sTurnB,
      at(sTurnB, null, null, INTAKE_Z),
      at(sTurnB, null, INTAKE_CHANNEL.y, INTAKE_Z),
    ],
  },
  {
    id: "raw-a",
    medium: "water",
    r: 3.2,
    fromStub: true,
    pts: [
      dTopA,
      at(dTurnA, null, null, RAW_HEADER_Z),
      at(dTurnA, null, RAW_HEADER_Y, RAW_HEADER_Z),
      rawTee,
    ],
  },
  {
    id: "raw-b",
    medium: "water",
    r: 3.2,
    fromStub: true,
    pts: [dTopB, at(dTurnB, null, null, RAW_HEADER_Z), rawTee],
  },
  { id: "raw-in", medium: "water", r: 3.2, pts: [rawTee, at(rawTee, null, rawIn[1], null), rawIn] },
  {
    id: "to-aeration",
    medium: "water",
    r: 3.2,
    pts: [rawOut, [AERATION.plan.x, rawOut[1], BASIN_PIPE_Z]],
  },
  {
    id: "to-mix",
    medium: "water",
    r: 3.2,
    pts: [portFace(AERATION.ports[0] as WallPort), [FLASH_MIX.plan.x, TO_MIX_Y, BASIN_PIPE_Z]],
  },
  {
    id: "to-clarifier",
    bare: [false, true],
    medium: "water",
    r: 3.2,
    pts: [
      portFace(FLASH_MIX.ports[0] as WallPort),
      [FEED_RUN_X, MIX_OUT_Y, BASIN_PIPE_Z],
      [FEED_RUN_X, MIX_OUT_Y, zOn(3.2)],
      [FEED_RUN_X, SETTLING.y + 10, zOn(3.2)],
      [FEED_X, SETTLING.y + 10, zOn(3.2)],
      [FEED_X, FEED_Y, zOn(3.2)],
      [FEED_X, FEED_Y, FEED_HIGH],
      [FEED_X, spout[1], FEED_HIGH],
      [FEED_X, spout[1], spout[2] + 1.5],
    ],
  },
  {
    id: "air",
    bare: [false, true],
    medium: "air",
    r: 1.2,
    pts: [
      blowerOut,
      [blowerOut[0], blowerOut[1] + 14, blowerOut[2]],
      [blowerOut[0], blowerOut[1] + 14, 66],
      [AIR_DROP[0], AIR_DROP[1], 66],
      [AIR_DROP[0], AIR_DROP[1], AERATION.waterZ],
    ],
  },
  { id: "tote", medium: "dosing", r: 1.9, pts: [doseFace, at(doseFace, TOTE_VALVE_X, null, null)] },
  {
    id: "dosing",
    bend: DROP_BEND,
    bare: [false, true],
    medium: "dosing",
    r: 1.76,
    fromStub: true,
    pts: [
      doseTop,
      doseTurn,
      [DOSE_NOZZLE[0], DOSE_NOZZLE[1], DOSE_HIGH],
      [DOSE_NOZZLE[0], DOSE_NOZZLE[1], DOSE_NOZZLE[2] + 1],
    ],
  },
  {
    id: "sludge-draw",
    medium: "sludge",
    r: 2.2,
    pts: [clarSludge, clarSludgeElbow, at(sluTurn, null, null, clarSludge[2]), sluFace],
  },
  {
    id: "sludge",
    bare: [false, true],
    medium: "sludge",
    r: 2.2,
    fromStub: true,
    pts: [sluTop, sluRise, at(SUMP_C, null, null, sluRise[2]), SUMP_C],
  },
  {
    id: "to-well",
    medium: "water",
    r: 3.2,
    pts: [clarOut, at(clarOut, WELL_JOG_X, null, null), at(wellIn, WELL_JOG_X, null, null), wellIn],
  },
  { id: "well-out", medium: "water", r: 3.4, pts: [wellOut, wellTee] },
  {
    id: "well-out-a",
    medium: "water",
    r: 3.4,
    pts: [
      wellTee,
      at(wellTee, null, null, SUCTION_HEADER_Z),
      at(wellTee, null, SUCTION_HEADER_Y, SUCTION_HEADER_Z),
      at(wellTee, dtTurnA[0], SUCTION_HEADER_Y, SUCTION_HEADER_Z),
      at(dtTurnA, null, null, SUCTION_HEADER_Z),
      dtTurnA,
      dtFaceA,
    ],
  },
  {
    id: "well-out-b",
    medium: "water",
    r: 3.4,
    pts: [wellTee, dtFaceB],
  },
  {
    id: "dist-a",
    bend: DROP_BEND,
    medium: "water",
    r: OUTFALL_PIPE_R,
    fromStub: true,
    pts: riserBack(dtTopA, dtRiseA),
  },
  {
    id: "dist-b",
    bend: DROP_BEND,
    medium: "water",
    r: OUTFALL_PIPE_R,
    fromStub: true,
    pts: [...riserBack(dtTopB, dtRiseB), mainTee],
  },
  {
    id: "to-outfall",
    medium: "water",
    r: OUTFALL_PIPE_R,
    pts: [mainTee, outfallC, at(outfallC, null, null, OUTFALL_LID + 1.6)],
  },
];

export const PIPE_LAYOUT: PipeLayout = {
  z: HIGH,
  flanged: true,
  routes: ROUTES,
  posts: [
    [-182, rawOut[1], 3.2, BASIN_PIPE_Z],
    [-168, rawOut[1], 3.2, BASIN_PIPE_Z],
    [FEED_RUN_X, 10, 3.2, zOn(3.2)],
    [FEED_RUN_X, 45, 3.2, zOn(3.2)],
    [FEED_RUN_X, 80, 3.2, zOn(3.2)],
    [WELL_JOG_X, (clarOut[1] + wellIn[1]) / 2, 3.2, wellIn[2]],
    [-153, wellIn[1], 3.2, wellIn[2]],
    [-350, MAIN_Y, OUTFALL_PIPE_R, MAIN_Z, 0],
    [-455, MAIN_Y, OUTFALL_PIPE_R, MAIN_Z, 0],
  ],
};
