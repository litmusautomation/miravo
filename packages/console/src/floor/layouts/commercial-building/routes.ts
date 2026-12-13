import { BOILER_GAS_IN } from "../../geometry/boiler";
import type { PipeLayout, PipePost, PipeRoute } from "../../geometry/pipes";
import { PUMP_RISER_R } from "../../geometry/pump";
import { GAS_IN, GAS_OUT } from "../../geometry/site-instruments";
import { branchZ, CHASE_Y, chaseXs, FLOOR_Z, ROOF_Z, SLAB, SUPPLY_Y } from "../../geometry/tower";
import {
  ahuPort,
  DIFFUSER_XS,
  diffuserPort,
  HDR_R,
  HDR_WEST,
  RAD_W,
  RAD_XS,
  RAD_Z0,
  RET_HDR_Y,
  RETURN_HDR_DZ,
  returnPort,
  SUP_HDR_Y,
  SUPPLY_HDR_DZ,
  TAIL_R,
} from "../../geometry/tower-interior";
import type { Vec3 } from "../../kit/types";
import {
  AHU_PORTS,
  BOILER_AT,
  BOILER_RETURN_AT,
  BOILER_SUPPLY_AT,
  CHILLER_AT,
  CHILLER_IN,
  CHILLER_OUT,
  ELEC_ROOM,
  GAS_AT,
  GEN_CONDUIT_Z,
  GEN_GLAND,
  GENSET_AT,
  PUMP_PORTS,
  PUMP_SCALES,
} from "./scene";

export const GLAND = { y: GENSET_AT[1], z: 26 } as const;

function cutDown(from: number, to: number): number[] {
  const cuts = [...FLOOR_Z].filter((z) => z > 0 && z < from && z > to).sort((a, b) => b - a);
  return [from, ...cuts, to];
}

const DUCT_R = 3.2;
const NECK_R = 2.2;
const ROOF_UNDER = ROOF_Z - SLAB;

function chaseDuct(id: string, x: number, zEnd: number, tail: readonly Vec3[]): PipeRoute[] {
  const zs = cutDown(ROOF_UNDER, zEnd);
  return zs.slice(0, -1).map((z, i) => {
    const pts: Vec3[] = [
      [x, CHASE_Y, z],
      [x, CHASE_Y, zs[i + 1] ?? 0],
    ];
    if (i === zs.length - 2) pts.push(...tail);
    return {
      id: `${id}${i}`,
      medium: "duct",
      r: DUCT_R,
      reverse: id.startsWith("ret"),
      bend: 2,
      bare: [i === 0, false] as const,
      pts,
    };
  });
}

const unitDucts: PipeRoute[] = [0, 1, 2].flatMap((f) => {
  const zc = branchZ(f);
  const [sx, rx] = chaseXs(f);
  // farthest diffuser last: the supply run turns out of the chase at zc and ends on it, the others tee off it
  const xs = [...(DIFFUSER_XS[f] ?? [])].sort((a, b) => Math.abs(a - sx) - Math.abs(b - sx));
  const far = xs[xs.length - 1] ?? sx;
  const necks: PipeRoute[] = xs.slice(0, -1).map((dx, i) => ({
    id: `sup${f}-n${i}`,
    medium: "duct",
    r: NECK_R,
    pts: [[dx, SUPPLY_Y, zc], diffuserPort(dx, f)],
  }));
  return [
    ...chaseDuct(`sup${f}-`, sx, zc, [
      [sx, SUPPLY_Y, zc],
      [far, SUPPLY_Y, zc],
      diffuserPort(far, f),
    ]),
    ...necks,
    ...chaseDuct(`ret${f}-`, rx, returnPort(f)[2], []),
  ];
});

const [ahuA, ahuB] = AHU_PORTS;
const LANE_Y = -279;
const MAIN_X = ahuPort[0];
const LANE_Z = 40;
const ahuDucts: PipeRoute[] = [
  {
    id: "ahu-a",
    medium: "duct",
    r: 3.5,
    pts: [
      ahuA.discharge,
      [ahuA.discharge[0], LANE_Y, ahuA.discharge[2]],
      [ahuA.discharge[0], LANE_Y, LANE_Z],
    ],
  },
  {
    id: "ahu-b",
    medium: "duct",
    r: 3.5,
    pts: [
      ahuB.discharge,
      [ahuB.discharge[0], LANE_Y, ahuB.discharge[2]],
      [ahuB.discharge[0], LANE_Y, LANE_Z],
      [MAIN_X, LANE_Y, LANE_Z],
      [MAIN_X, -266.5, LANE_Z],
    ],
  },
  {
    id: "ahu-in",
    medium: "duct",
    r: 3.5,
    pts: [[MAIN_X, -265, LANE_Z], [MAIN_X, ahuPort[1], LANE_Z], ahuPort],
  },
];

const chOut: Vec3 = [
  CHILLER_AT[0] + CHILLER_OUT[0],
  CHILLER_AT[1] + CHILLER_OUT[1],
  CHILLER_OUT[2],
];
const chIn: Vec3 = [CHILLER_AT[0] + CHILLER_IN[0], CHILLER_AT[1] + CHILLER_IN[1], CHILLER_IN[2]];
const [pumpC, pumpH] = PUMP_PORTS;
const RET_Z = 46;
const SUP_BRANCH_Y = -360;
const LOW_Z = pumpC.suction[2];
const HDR_Y = pumpC.suction[1];
const coilY = ahuA.supply[1];
const overhead = (x: number): Vec3[] => [
  [x, coilY, RET_Z],
  [x, HDR_Y, RET_Z],
  [x, HDR_Y, LOW_Z],
];
const chw: PipeRoute[] = [
  {
    id: "chw-dis",
    medium: "coolantret",
    r: PUMP_RISER_R * PUMP_SCALES[0],
    fromStub: true,
    pts: [pumpC.riser, [pumpC.riser[0], pumpC.riser[1], chIn[2]], chIn],
  },
  {
    id: "chw-sup",
    medium: "coolant",
    r: 2.6,
    pts: [chOut, [chOut[0], coilY, chOut[2]], ahuA.supply],
  },
  {
    id: "chw-sup-b",
    medium: "coolant",
    r: 2.6,
    pts: [
      [chOut[0], SUP_BRANCH_Y, chOut[2]],
      [ahuB.supply[0], SUP_BRANCH_Y, chOut[2]],
      [ahuB.supply[0], coilY, chOut[2]],
      ahuB.supply,
    ],
  },
  {
    id: "chw-ret-b",
    medium: "coolantret",
    r: 2.6,
    pts: [ahuB.ret, ...overhead(ahuB.ret[0]), pumpC.suction],
  },
  { id: "chw-ret", medium: "coolantret", r: 2.6, pts: [ahuA.ret, ...overhead(ahuA.ret[0])] },
];

const RISER_X = -6;
const SUP_Y = SUP_HDR_Y;
const RET_Y = -258;
const RET_JOG_X = -18;
const HW_RET_LANE_Y = -180;
const HW_RET_LANE_X = pumpH.suction[0] + 40;
const HW_SUP_FEED_Z = 70;
const HW_DIS_Z = BOILER_RETURN_AT[2] + 20;
const hwRiser = (
  id: string,
  y: number,
  medium: string,
  r: number,
  z0: number,
  z1: number,
): PipeRoute[] =>
  cutDown(z1, z0)
    .slice(0, -1)
    .map((z, i, a) => {
      const lo = i === a.length - 1 ? z0 : (cutDown(z1, z0)[i + 1] ?? z0);
      return {
        id: `${id}${i}`,
        medium,
        r,
        reverse: medium === "hotret" || z <= HW_SUP_FEED_Z,
        blind: [i === a.length - 1, i === 0] as const,
        pts: [
          [RISER_X, y, lo],
          [RISER_X, y, z],
        ] as Vec3[],
      };
    });
const hotHeaders: PipeRoute[] = FLOOR_Z.flatMap((z0, f) => {
  const sz = z0 + SUPPLY_HDR_DZ;
  const rz = z0 + RETURN_HDR_DZ;
  return [
    {
      id: `hw-s${f}`,
      medium: "heat",
      r: HDR_R,
      blind: [false, true] as const,
      pts: [
        [RISER_X, SUP_Y, sz],
        [HDR_WEST, SUP_Y, sz],
      ] as Vec3[],
    },
    {
      id: `hw-r${f}`,
      medium: "hotret",
      r: HDR_R,
      blind: [true, false] as const,
      pts: [
        [HDR_WEST, RET_HDR_Y, rz],
        [RET_JOG_X, RET_HDR_Y, rz],
        [RET_JOG_X, RET_Y, rz],
        [RISER_X, RET_Y, rz],
      ] as Vec3[],
    },
    ...RAD_XS.flatMap((rx, i): PipeRoute[] => [
      {
        id: `hw-st${f}-${i}`,
        medium: "heat",
        r: TAIL_R,
        bare: [false, true],
        pts: [
          [rx + RAD_W - 3, SUP_Y, sz],
          [rx + RAD_W - 3, SUP_Y, z0 + RAD_Z0],
        ],
      },
      {
        id: `hw-rt${f}-${i}`,
        medium: "hotret",
        r: TAIL_R,
        bare: [true, false],
        pts: [
          [rx + 3, RET_HDR_Y, z0 + RAD_Z0],
          [rx + 3, RET_HDR_Y, rz],
        ],
      },
    ]),
  ];
});
const hw: PipeRoute[] = [
  ...hwRiser("hw-sr", SUP_Y, "heat", 2.2, 5, FLOOR_Z[2] + SUPPLY_HDR_DZ + 6),
  ...hwRiser("hw-rr", RET_Y, "hotret", 2.2, 3, FLOOR_Z[2] + RETURN_HDR_DZ + 6),
  {
    id: "hw-feed-s",
    medium: "heat",
    r: 2.2,
    pts: [
      BOILER_SUPPLY_AT,
      [BOILER_SUPPLY_AT[0], BOILER_SUPPLY_AT[1], HW_SUP_FEED_Z],
      [BOILER_SUPPLY_AT[0], SUP_Y, HW_SUP_FEED_Z],
      [RISER_X, SUP_Y, HW_SUP_FEED_Z],
    ],
  },
  {
    id: "hw-feed-r",
    medium: "hotret",
    r: 2.2,
    pts: [
      [RISER_X, RET_Y, pumpH.suction[2]],
      [RISER_X, HW_RET_LANE_Y, pumpH.suction[2]],
      [HW_RET_LANE_X, HW_RET_LANE_Y, pumpH.suction[2]],
      [HW_RET_LANE_X, pumpH.suction[1], pumpH.suction[2]],
      pumpH.suction,
    ],
  },
  {
    id: "hw-dis",
    medium: "hotret",
    r: PUMP_RISER_R * PUMP_SCALES[1],
    fromStub: true,
    pts: [
      pumpH.riser,
      [pumpH.riser[0], pumpH.riser[1], HW_DIS_Z],
      [BOILER_RETURN_AT[0], BOILER_RETURN_AT[1], HW_DIS_Z],
      BOILER_RETURN_AT,
    ],
  },
];

const gland: Vec3 = [GENSET_AT[0] + GEN_GLAND[0], GENSET_AT[1] + GEN_GLAND[1], GEN_GLAND[2]];
const roomFace = ELEC_ROOM.x + ELEC_ROOM.w;
const cable: PipeRoute[] = [
  {
    id: "gen-cable",
    medium: "cable",
    r: 1.6,
    pts: [
      gland,
      [gland[0], gland[1], GEN_CONDUIT_Z],
      [roomFace + 12, gland[1], GEN_CONDUIT_Z],
      [roomFace + 12, gland[1], GLAND.z],
      [roomFace, gland[1], GLAND.z],
    ],
  },
];

const port = ([x, y]: readonly [number, number], [dx, dy, z]: Vec3): Vec3 => [x + dx, y + dy, z];
const gasIn = port(GAS_AT, GAS_IN);
const gasOut = port(GAS_AT, GAS_OUT);
const burner = port(BOILER_AT, BOILER_GAS_IN);
const burnerX = burner[0] + 10;
const gasRiserX = HW_RET_LANE_X - 9;
const gasLaneY = -206;
const ROUTES: readonly PipeRoute[] = [
  {
    id: "gas-in",
    medium: "gas",
    r: 1.6,
    pts: [[gasIn[0] - 8, gasIn[1], 0], [gasIn[0] - 8, gasIn[1], gasIn[2]], gasIn],
  },
  {
    id: "gas-out",
    medium: "gas",
    r: 1.6,
    pts: [
      gasOut,
      [gasRiserX, gasOut[1], gasOut[2]],
      [gasRiserX, gasOut[1], burner[2]],
      [gasRiserX, gasLaneY, burner[2]],
      [burnerX, gasLaneY, burner[2]],
      [burnerX, burner[1], burner[2]],
      burner,
    ],
  },
  ...hotHeaders,
  ...unitDucts,
  ...chw,
  ...ahuDucts,
  ...hw,
  ...cable,
];

const post = (x: number, y: number, r: number, z: number, base = 0): PipePost => [x, y, r, z, base];
const POSTS: readonly PipePost[] = [
  post(12, gasOut[1], 1.6, gasOut[2]),
  post(76, gasOut[1], 1.6, gasOut[2]),
  post(140, gasLaneY, 1.6, burner[2]),
  post(180, LANE_Y, 3.5, LANE_Z),
  post(60, LANE_Y, 3.5, LANE_Z),
  post(20, LANE_Y, 3.5, LANE_Z),
  post(40, SUP_Y, 2.2, HW_SUP_FEED_Z, 4),
  post(chOut[0], -416, 2.6, chOut[2]),
  post(chIn[0], -405, 2.6, chOut[2]),
  ...[110, 150, 190].flatMap((x) => [
    post(x, SUP_BRANCH_Y, 2.6, chOut[2]),
    post(x, HDR_Y, 2.6, LOW_Z),
  ]),
  post(gland[0] - 20, gland[1], 1.6, GEN_CONDUIT_Z, 1.6),
];

export const PIPE_LAYOUT: PipeLayout = { z: 10, flanged: true, routes: ROUTES, posts: POSTS };
