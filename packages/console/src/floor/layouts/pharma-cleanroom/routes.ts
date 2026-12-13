import { BOILER_RETURN, BOILER_SUPPLY } from "../../geometry/boiler";
import { type RoomSpec, TERMINAL_TOP, TERMINAL_Y } from "../../geometry/cleanroom";
import type { PipeLayout, PipePost, PipeRoute } from "../../geometry/pipes";
import { RTU_SUPPLY } from "../../geometry/rtu";
import { tankPort } from "../../geometry/tank";
import type { Vec3 } from "../../kit/types";
import {
  ahuWorld,
  BUFFER,
  BUFFER_AT,
  CHILLER_IN,
  CHILLER_OUT,
  CHILLERS,
  DISCHARGE_TOP,
  PUMP_SCALE,
  PUMPS,
  ROOMS,
  RTUS,
  STEAM_AT,
  STEAM_SCALE,
  SUCTION_FACE,
} from "./scene";

const plus = (c: readonly [number, number], p: Vec3, scale = 1): Vec3 => [
  c[0] + p[0] * scale,
  c[1] + p[1] * scale,
  p[2] * scale,
];
const at = (p: Vec3, x: number | null, y: number | null, z: number | null): Vec3 => [
  x ?? p[0],
  y ?? p[1],
  z ?? p[2],
];
const port = (role: "inlet" | "outlet"): Vec3 => {
  const n = BUFFER.nozzles.find((m) => m.role === role);
  return n ? plus(BUFFER_AT, tankPort(BUFFER, n)) : [0, 0, 0];
};

const [chillerA = [0, 0], chillerB = [0, 0]] = CHILLERS;
const [duty = [0, 0], standby = [0, 0]] = PUMPS;
const [rtuA = [0, 0], rtuB = [0, 0]] = RTUS;
const ahu = (kind: RoomSpec["kind"]) => {
  const room = ROOMS.find((r) => r.kind === kind);
  if (!room) throw new Error(`No room of kind '${kind}'. Add it to ROOMS in scene.ts.`);
  return ahuWorld(room);
};

const IN_Y = -305;
const IN_Z = 72;
const OUT_Y = -318;
const OUT_Z = 84;
const CHWS_LANE: readonly [x: number, z: number] = [-130, 34];
const STEAM_STEP = 16;
const STEAM_LANE: readonly [x: number, z: number] = [
  plus(STEAM_AT, BOILER_SUPPLY, STEAM_SCALE)[0] - STEAM_STEP,
  54,
];
const CHWR_LANE: readonly [x: number, z: number] = [40, 108];
const CHWR_RUN_Y = -300;
const STEAM_Y = -82;
const STEAM_Z = 108;
const CHWS_Y = -74;
const CHWS_Z = 108;
const CHWR_Y = -66;
const CHWR_Z = 108;
const BRANCH_Z = 92;
const AIR_Y = -90;
const BLIND = 6;
const DUCT_Y = TERMINAL_Y;

const riser = (c: readonly [number, number]) =>
  plus(c, [DISCHARGE_TOP[0], DISCHARGE_TOP[1], DISCHARGE_TOP[2] - 3 * PUMP_SCALE]);
const face = (c: readonly [number, number]) => plus(c, SUCTION_FACE);
const suctionAt = port("outlet");
const SUCTION_X = face(standby)[0] + 13;
const TEE_Y = -302;
const DUTY_TURN_X = face(duty)[0] + 8;
const chIn = (c: readonly [number, number]) => plus(c, CHILLER_IN);
const chOut = (c: readonly [number, number]) => plus(c, CHILLER_OUT);
const steamOut = plus(STEAM_AT, BOILER_SUPPLY, STEAM_SCALE);
const feedIn = plus(STEAM_AT, BOILER_RETURN, STEAM_SCALE);
const collar = (c: readonly [number, number]) => plus(c, RTU_SUPPLY);
const FEED_Y = -410;

const xs = (pick: (a: ReturnType<typeof ahuWorld>) => Vec3) =>
  ROOMS.map((r) => pick(ahu(r.kind))[0]);
const span = (pick: (a: ReturnType<typeof ahuWorld>) => Vec3, ...extra: number[]) => {
  const all = [...xs(pick), ...extra];
  return [Math.min(...all) - BLIND, Math.max(...all) + BLIND] as const;
};

export const COILS: ReadonlyMap<string, number> = new Map([
  ["chws:w", xs((a) => a.chwSupply).filter((x) => x < CHWS_LANE[0]).length],
  ["chws:e", xs((a) => a.chwSupply).filter((x) => x > CHWS_LANE[0]).length],
  ["chwr:w", xs((a) => a.chwReturn).filter((x) => x < CHWR_LANE[0]).length],
  ["chwr:e", xs((a) => a.chwReturn).filter((x) => x > CHWR_LANE[0]).length],
]);

const header = (
  id: string,
  medium: string,
  r: number,
  [west, east]: readonly [number, number],
  tee: number,
  y: number,
  z: number,
  inward: boolean,
): PipeRoute[] => [
  {
    id: `${id}:w`,
    medium,
    r,
    ...(inward
      ? { blind: [true, false] as const, pts: [[west, y, z] as Vec3, [tee, y, z] as Vec3] }
      : { blind: [false, true] as const, pts: [[tee, y, z] as Vec3, [west, y, z] as Vec3] }),
  },
  {
    id: `${id}:e`,
    medium,
    r,
    ...(inward
      ? {
          blind: [false, true] as const,
          reverse: true,
          pts: [[tee, y, z] as Vec3, [east, y, z] as Vec3],
        }
      : { blind: [false, true] as const, pts: [[tee, y, z] as Vec3, [east, y, z] as Vec3] }),
  },
];

const branches = ROOMS.flatMap((r): PipeRoute[] => {
  const a = ahu(r.kind);
  return [
    {
      id: `chws:${r.kind}`,
      medium: "coolant",
      r: 1.8,
      pts: [
        at(a.chwSupply, null, CHWS_Y, CHWS_Z),
        at(a.chwSupply, null, CHWS_Y, BRANCH_Z),
        at(a.chwSupply, null, null, BRANCH_Z),
        a.chwSupply,
      ],
    },
    {
      id: `chwr:${r.kind}`,
      medium: "coolantret",
      r: 1.8,
      pts: [
        a.chwReturn,
        at(a.chwReturn, null, null, BRANCH_Z),
        at(a.chwReturn, null, CHWR_Y, BRANCH_Z),
        at(a.chwReturn, null, CHWR_Y, CHWR_Z),
      ],
    },
    {
      id: `steam:${r.kind}`,
      medium: "steam",
      r: 1.6,
      pts: [
        at(a.steam, null, STEAM_Y, STEAM_Z),
        at(a.steam, null, STEAM_Y, BRANCH_Z),
        at(a.steam, null, null, BRANCH_Z),
        a.steam,
      ],
    },
  ];
});

const supplies = ROOMS.flatMap((r): PipeRoute[] => {
  const d = ahu(r.kind).discharge;
  const [first = 0, ...rest] = r.terminals;
  const down = (tx: number): Vec3[] => [
    [tx, DUCT_Y, d[2]],
    [tx, DUCT_Y, TERMINAL_TOP],
  ];
  return [
    {
      id: `supply:${r.kind}`,
      medium: "duct",
      r: 3,
      bare: [false, true],
      pts: [d, at(d, null, DUCT_Y, null), ...down(first)],
    },
    ...rest.map(
      (tx, i): PipeRoute => ({
        id: `supply:${r.kind}:${i + 2}`,
        medium: "duct",
        r: 3,
        bare: [false, true],
        pts: down(tx),
      }),
    ),
  ];
});

const makeup = (
  key: string,
  unit: readonly [number, number],
  [west, east]: readonly [RoomSpec["kind"], RoomSpec["kind"]],
): PipeRoute[] => {
  const c = collar(unit);
  const end = ahu(west).intake;
  const branch = ahu(east).intake;
  const tee = at(branch, null, AIR_Y, null);
  const z = end[2];
  return [
    {
      id: `oa:${key}`,
      medium: "duct",
      r: 4,
      pts: [c, at(c, null, null, z), [c[0], AIR_Y, z], tee],
    },
    { id: `oa:${west}`, medium: "duct", r: 4, pts: [tee, at(end, null, AIR_Y, null), end] },
    { id: `oa:${east}`, medium: "duct", r: 4, pts: [tee, branch] },
  ];
};

const ROUTES: readonly PipeRoute[] = [
  // branches first: each header then covers the end that rises into it
  ...branches,
  {
    id: "suction",
    medium: "coolantret",
    r: 2.6,
    pts: [suctionAt, at(suctionAt, SUCTION_X, null, null), [SUCTION_X, TEE_Y, suctionAt[2]]],
  },
  {
    id: "suction:standby",
    medium: "coolantret",
    r: 2.6,
    pts: [
      [SUCTION_X, TEE_Y, suctionAt[2]],
      at(face(standby), SUCTION_X, null, null),
      face(standby),
    ],
  },
  {
    id: "suction:duty",
    medium: "coolantret",
    r: 2.6,
    pts: [
      [SUCTION_X, TEE_Y, suctionAt[2]],
      [DUTY_TURN_X, TEE_Y, suctionAt[2]],
      at(face(duty), DUTY_TURN_X, null, null),
      face(duty),
    ],
  },
  // chillers -> down into the lane, across the gap, up behind the mezzanine to the supply header.
  // The supply side lies behind the pumps' discharge header, so it draws first: its risers pass
  // behind the header's pipe instead of over it.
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
      [CHWS_LANE[0], OUT_Y, OUT_Z],
      [CHWS_LANE[0], OUT_Y, CHWS_LANE[1]],
      [CHWS_LANE[0], CHWS_Y, CHWS_LANE[1]],
      [CHWS_LANE[0], CHWS_Y, CHWS_Z],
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
      r: 3.2 * PUMP_SCALE,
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
  ...header(
    "chws",
    "coolant",
    2.6,
    span((a) => a.chwSupply),
    CHWS_LANE[0],
    CHWS_Y,
    CHWS_Z,
    false,
  ),
  ...header(
    "chwr",
    "coolantret",
    2.6,
    span((a) => a.chwReturn),
    CHWR_LANE[0],
    CHWR_Y,
    CHWR_Z,
    true,
  ),
  {
    id: "chwr",
    medium: "coolantret",
    r: 2.6,
    pts: [
      [CHWR_LANE[0], CHWR_Y, CHWR_Z],
      [CHWR_LANE[0], CHWR_RUN_Y, CHWR_LANE[1]],
      [port("inlet")[0], CHWR_RUN_Y, CHWR_LANE[1]],
      at(port("inlet"), null, null, CHWR_LANE[1]),
      port("inlet"),
    ],
  },
  {
    id: "steam",
    medium: "steam",
    r: 1.8,
    pts: [
      steamOut,
      at(steamOut, null, null, STEAM_LANE[1]),
      at(steamOut, STEAM_LANE[0], null, STEAM_LANE[1]),
      [STEAM_LANE[0], STEAM_Y, STEAM_LANE[1]],
      [STEAM_LANE[0], STEAM_Y, STEAM_Z],
    ],
  },
  ...header(
    "steam",
    "steam",
    1.8,
    span((a) => a.steam),
    STEAM_LANE[0],
    STEAM_Y,
    STEAM_Z,
    false,
  ),
  {
    id: "feed",
    medium: "pw",
    r: 1.6,
    reverse: true,
    bare: [false, true],
    pts: [
      feedIn,
      at(feedIn, null, null, 50),
      at(feedIn, null, FEED_Y, 50),
      at(feedIn, null, FEED_Y, -14),
    ],
  },
  ...makeup("a", rtuA, ["grade-c", "grade-b"]),
  ...makeup("b", rtuB, ["gowning", "grade-d"]),
  ...supplies,
];

const LANES: readonly (readonly [number, number, number])[] = [
  [CHWS_LANE[0], 2.6, CHWS_LANE[1]],
  [CHWR_LANE[0], 2.6, CHWR_LANE[1]],
  [STEAM_LANE[0], 1.8, STEAM_LANE[1]],
  [collar(rtuA)[0], 4, ahu("grade-b").intake[2]],
  [collar(rtuB)[0], 4, ahu("grade-b").intake[2]],
];
const POSTS: readonly PipePost[] = [
  ...LANES.map(([x, r, z]): PipePost => [x, -110, r, z]),
  ...LANES.map(([x, r, z]): PipePost => [x, -190, r, z, 0]),
  [-300, IN_Y, 2.6, IN_Z, 0],
  [-300, OUT_Y, 2.6, OUT_Z, 0],
  ...[-250, -110, 40].map((x): PipePost => [x, CHWS_Y, 2.6, CHWS_Z]),
  ...[-230, -90, 45].map((x): PipePost => [x, CHWR_Y, 2.6, CHWR_Z]),
  ...[-240, -110, 40].map((x): PipePost => [x, STEAM_Y, 1.8, STEAM_Z]),
];

export const PIPE_LAYOUT: PipeLayout = { z: 10, flanged: true, routes: ROUTES, posts: POSTS };
