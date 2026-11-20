import { BOILER_RETURN, BOILER_SUPPLY } from "../../geometry/boiler";
import type { PipeLayout, PipePost, PipeRoute } from "../../geometry/pipes";
import { SUB_PRIMARY } from "../../geometry/substation";
import { tankPort } from "../../geometry/tank";
import type { Vec3 } from "../../kit/types";
import {
  ACCUMULATOR,
  ACCUMULATOR_AT,
  BOILERS,
  DISCHARGE_TOP,
  PUMPS,
  type PumpSite,
  SITES,
  SKID_Y,
  SUCTION_FACE,
} from "./scene";

const local = (site: PumpSite, p: Vec3): Vec3 => [
  site.c[0] + p[0] * site.scale,
  site.c[1] + p[1] * site.scale,
  p[2] * site.scale,
];
const at = (p: Vec3, x: number | null, y: number | null, z: number | null): Vec3 => [
  x ?? p[0],
  y ?? p[1],
  z ?? p[2],
];
const port = (i: number): Vec3 => {
  const n = ACCUMULATOR.nozzles[i];
  const [x, y, z] = n ? tankPort(ACCUMULATOR, n) : [0, 0, 0];
  return [ACCUMULATOR_AT[0] + x, ACCUMULATOR_AT[1] + y, z];
};

const SUP_X = (BOILERS[0]?.[0] ?? 0) + BOILER_SUPPLY[0];
const RET_X = (BOILERS[0]?.[0] ?? 0) + BOILER_RETURN[0];
const NOZZLE_Z = BOILER_SUPPLY[2];
const SUP_Z = 80;
const RET_Z = 84;
const [yB1 = 0, yB2 = 0, yB3 = 0] = BOILERS.map((c) => c[1]);
const accIn = port(0);
const accOut = port(1);

const { primaryA, primaryB, networkA, networkB } = PUMPS;
const riser = (s: PumpSite) => local(s, [DISCHARGE_TOP[0], DISCHARGE_TOP[1], DISCHARGE_TOP[2] - 3]);
const face = (s: PumpSite) => local(s, SUCTION_FACE);
const TURN = 10;
const turnOf = (s: PumpSite): Vec3 => at(face(s), face(s)[0] + TURN * s.scale, null, null);
const COLLECT_Z = 72;
const HDR_Y = -106;
const SUCTION_Z = face(primaryA)[2];

const MAIN_X = 220;
const RET_MAIN_X = 232;
const NET_R = 3.2 * PUMPS.networkA.scale;
const HIGH = 100;
const STEP_Z = HIGH - 18;
const DROP_Y = -40;
const SUP_ON = SUB_PRIMARY[0][2];
const RET_ON = SUB_PRIMARY[1][2];
const TRUNK_Y = SKID_Y + SUB_PRIMARY[0][1] + 30;
const END_X = Math.min(...SITES.map((s) => s.skid[0])) + SUB_PRIMARY[0][0] - 14;

const ROUTES: readonly PipeRoute[] = [
  {
    id: "sup-1",
    medium: "heat",
    r: 3.2,
    pts: [
      [SUP_X, yB1, NOZZLE_Z],
      [SUP_X, yB1, SUP_Z],
      [SUP_X, accIn[1], SUP_Z],
    ],
  },
  {
    id: "sup-23",
    medium: "heat",
    r: 3.2,
    reverse: true,
    pts: [
      [SUP_X, accIn[1], SUP_Z],
      [SUP_X, yB2, SUP_Z],
    ],
  },
  {
    id: "sup-3",
    medium: "heat",
    r: 3.2,
    reverse: true,
    pts: [
      [SUP_X, yB2, SUP_Z],
      [SUP_X, yB3, SUP_Z],
      [SUP_X, yB3, NOZZLE_Z],
    ],
  },
  {
    id: "sup-2",
    medium: "heat",
    r: 3.2,
    pts: [
      [SUP_X, yB2, NOZZLE_Z],
      [SUP_X, yB2, SUP_Z],
    ],
  },
  { id: "to-acc", medium: "heat", r: 3.4, pts: [[SUP_X, accIn[1], SUP_Z], accIn] },
  {
    id: "ret-b",
    medium: "heatret",
    r: 3.2,
    fromStub: true,
    pts: [
      riser(primaryB),
      at(riser(primaryB), null, null, COLLECT_Z),
      at(riser(primaryA), null, null, COLLECT_Z),
    ],
  },
  {
    id: "ret-a",
    medium: "heatret",
    r: 3.2,
    fromStub: true,
    pts: [riser(primaryA), at(riser(primaryA), null, null, COLLECT_Z)],
  },
  {
    id: "ret-collect",
    medium: "heatret",
    r: 3.2,
    bend: 6,
    pts: [
      at(riser(primaryA), null, null, COLLECT_Z),
      at(riser(primaryA), RET_X, null, COLLECT_Z),
      at(riser(primaryA), RET_X, null, RET_Z),
      [RET_X, yB3, RET_Z],
    ],
  },
  {
    id: "ret-12",
    medium: "heatret",
    r: 3.2,
    pts: [
      [RET_X, yB3, RET_Z],
      [RET_X, yB2, RET_Z],
    ],
  },
  {
    id: "ret-1",
    medium: "heatret",
    r: 3.2,
    pts: [
      [RET_X, yB2, RET_Z],
      [RET_X, yB1, RET_Z],
      [RET_X, yB1, NOZZLE_Z],
    ],
  },
  {
    id: "ret-2",
    medium: "heatret",
    r: 3.2,
    pts: [
      [RET_X, yB2, RET_Z],
      [RET_X, yB2, NOZZLE_Z],
    ],
  },
  {
    id: "ret-3",
    medium: "heatret",
    r: 3.2,
    pts: [
      [RET_X, yB3, RET_Z],
      [RET_X, yB3, NOZZLE_Z],
    ],
  },
  {
    id: "acc-out",
    medium: "heat",
    r: 3.4,
    pts: [accOut, at(turnOf(networkA), null, accOut[1], accOut[2])],
  },
  {
    id: "suction-nb",
    medium: "heat",
    r: 3.4,
    pts: [
      at(turnOf(networkA), null, accOut[1], accOut[2]),
      at(accOut, turnOf(networkB)[0], null, null),
      at(turnOf(networkB), null, accOut[1], null),
      turnOf(networkB),
      face(networkB),
    ],
  },
  {
    id: "suction-a",
    medium: "heat",
    r: 3.4,
    pts: [
      at(turnOf(networkA), null, accOut[1], accOut[2]),
      at(turnOf(networkA), null, accOut[1], null),
      turnOf(networkA),
      face(networkA),
    ],
  },
  // each customer's service: supply branch off the trunk into its stub, return from its stub onto the
  // trunk. Drawn before the trunk, whose runs pass in front of the branches' tees
  ...SITES.flatMap((s): PipeRoute[] => {
    const [sx, sy] = s.skid;
    const sup: Vec3 = [sx + SUB_PRIMARY[0][0], sy + SUB_PRIMARY[0][1], SUP_ON];
    const ret: Vec3 = [sx + SUB_PRIMARY[1][0], sy + SUB_PRIMARY[1][1], RET_ON];
    return [
      { id: `${s.key}-sup`, medium: "heat", r: 1.8, pts: [at(sup, null, TRUNK_Y, null), sup] },
      { id: `${s.key}-ret`, medium: "heatret", r: 1.8, pts: [ret, at(ret, null, TRUNK_Y, null)] },
    ];
  }),
  {
    id: "trunk-ret",
    medium: "heatret",
    r: 3.6,
    blind: [true, false],
    pts: [
      [END_X, TRUNK_Y, RET_ON],
      [RET_MAIN_X, TRUNK_Y, RET_ON],
      [RET_MAIN_X, HDR_Y, RET_ON],
      [RET_MAIN_X, HDR_Y, SUCTION_Z],
      at(turnOf(primaryB), null, HDR_Y, null),
    ],
  },
  {
    id: "suction-pa",
    medium: "heatret",
    r: 3.6,
    pts: [
      at(turnOf(primaryB), null, HDR_Y, null),
      at(turnOf(primaryA), null, HDR_Y, null),
      turnOf(primaryA),
      face(primaryA),
    ],
  },
  {
    id: "sup-a",
    medium: "heat",
    r: NET_R,
    fromStub: true,
    pts: [
      riser(networkA),
      at(riser(networkA), null, null, HIGH),
      at(riser(networkB), null, null, HIGH),
    ],
  },
  {
    id: "trunk-sup",
    medium: "heat",
    r: 3.6,
    blind: [false, true],
    pts: [
      at(riser(networkB), null, null, HIGH),
      [MAIN_X, riser(networkA)[1], HIGH],
      [MAIN_X, riser(networkA)[1], STEP_Z],
      [MAIN_X, DROP_Y, STEP_Z],
      [MAIN_X, DROP_Y, SUP_ON],
      [MAIN_X, TRUNK_Y, SUP_ON],
      [END_X, TRUNK_Y, SUP_ON],
    ],
  },
  {
    id: "sup-b",
    medium: "heat",
    r: NET_R,
    fromStub: true,
    pts: [riser(networkB), at(riser(networkB), null, null, HIGH)],
  },
  {
    id: "suction-b",
    medium: "heatret",
    r: 3.2,
    pts: [face(primaryB), turnOf(primaryB), at(turnOf(primaryB), null, HDR_Y, null)],
  },
];

const POSTS: readonly PipePost[] = [
  [MAIN_X, -130, 3.6, STEP_Z],
  [MAIN_X, -70, 3.6, STEP_Z],
  [MAIN_X, 0, 3.6, SUP_ON, 0],
  [MAIN_X, 80, 3.6, SUP_ON, 0],
  [RET_MAIN_X, -60, 3.6, RET_ON],
  [RET_MAIN_X, 40, 3.6, RET_ON, 0],
  [RET_MAIN_X, 120, 3.6, RET_ON, 0],
  ...[150, 50, -40].map((x): PipePost => [x, HDR_Y, 3.6, SUCTION_Z]),
  [-120, HDR_Y, 3.6, SUCTION_Z, 0],
  ...[-230, -80, 75, 140].map((x): PipePost => [x, TRUNK_Y, 3.6, RET_ON, 0]),
];

export const PIPE_LAYOUT: PipeLayout = { z: 10, flanged: true, routes: ROUTES, posts: POSTS };
