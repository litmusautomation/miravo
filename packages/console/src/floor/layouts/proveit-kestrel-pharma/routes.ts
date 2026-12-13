/**
 * Kestrel's pipework. Utilities run in low lanes along the strip between the hall and the yards. A
 * line crossing a lane passes under it at floor level. A branch to a curing room's fan-coil or the
 * cartoner drops at its lane, passes the hall's front wall through a sleeve and runs on pipe shoes to
 * the inlet nozzle. The west-end services (kettle, mixer jackets, coater air) keep lane height through
 * the service-entry panel in the front wall and drop or rise at their consumer. Gel runs inside the
 * hall, kettle to mixers to the coater's feed pot and on to its pump.
 */
import { BOILER_GAS_IN, BOILER_SUPPLY } from "../../geometry/boiler";
import { COATER_AIR_IN, COATER_SUCTION_IN } from "../../geometry/coater";
import { CARTONER_AIR_IN } from "../../geometry/converting";
import { unitInlet } from "../../geometry/curing";
import { FEED_IN, FEED_OUT } from "../../geometry/patch-flow";
import type { PipeLayout, PipePost, PipeRoute } from "../../geometry/pipes";
import { RECEIVER_IN, RECEIVER_OUT, WATER_LOOP_OUT } from "../../geometry/plant-skids";
import { GAS_IN, GAS_OUT } from "../../geometry/site-instruments";
import {
  KETTLE_HW_IN,
  KETTLE_OUT,
  KETTLE_PW_IN,
  MIXER_IN,
  MIXER_JACKET_IN,
  MIXER_OUT,
} from "../../geometry/vessels";
import type { Vec3 } from "../../kit/types";
import {
  BOILER_AT,
  BOILER_SCALE,
  CARTONER_AT,
  CHILLER_AT,
  CHILLER_SCALE,
  COATER_AT,
  COMPRESSOR_SCALE,
  COMPRESSORS,
  FEED_AT,
  GAS_METER_AT,
  HALL,
  KETTLE_AT,
  MIXERS,
  RECEIVER_AT,
  ROOM_A,
  ROOM_B,
  WATER_AT,
} from "./scene";

type At = readonly [number, number];
const plus = (c: At, p: Vec3, s = 1): Vec3 => [c[0] + p[0] * s, c[1] + p[1] * s, p[2] * s];

/** Lanes along the strip: the y each service runs at, all at `LANE_Z`. */
const LANE_Y = { air: -18, pw: -10, chw: -2, hw: 6 } as const;
const LANE_Z = 16;
/** Height of a line run on shoes along the floor: under the lanes, the gel lines and into the hall. */
const LOW = 4;
const FRONT_Y = HALL.y + HALL.d;

const COMPRESSOR_OUT: Vec3 = [-43, 18, 24];
/** The chiller's one front nozzle (its supply; the floor pipes no returns). */
const CHILLER_OUT: Vec3 = [-34, 36.6, 40];
const acOut = (i: number): Vec3 => plus(COMPRESSORS[i] ?? [0, 0], COMPRESSOR_OUT, COMPRESSOR_SCALE);
const [ac1 = acOut(0), ac2 = acOut(1)] = [acOut(0), acOut(1)];
/** The discharge header runs low in front of the compressors, under their HMIs. */
const AIR_Y = 94;
const recIn = plus(RECEIVER_AT, RECEIVER_IN);
const recOut = plus(RECEIVER_AT, RECEIVER_OUT);
const chOut = plus(CHILLER_AT, CHILLER_OUT, CHILLER_SCALE);
/** The chiller supply leaves south, then runs round the west of the compressor bank to its lane. */
const CHW_YARD = { y: chOut[1] + 15, x: -510 } as const;
const pwOut = plus(WATER_AT, WATER_LOOP_OUT);
const blrOut = plus(BOILER_AT, BOILER_SUPPLY, BOILER_SCALE);
const gasIn = plus(GAS_METER_AT, GAS_IN);
const gasOut = plus(GAS_METER_AT, GAS_OUT);
const burnerIn = plus(BOILER_AT, BOILER_GAS_IN, BOILER_SCALE);
const GAS_RUN_Y = 130;
/** The boiler supply runs east over the burner and drops clear of it and its gas train. */
const HW_DROP_X = burnerIn[0] + 20;

const [mixA = [0, 0], mixB = [0, 0]] = MIXERS;
const kettleOut = plus(KETTLE_AT, KETTLE_OUT);
const kettleHw = plus(KETTLE_AT, KETTLE_HW_IN);
const kettlePw = plus(KETTLE_AT, KETTLE_PW_IN);
const jacket = (c: At): Vec3 => plus(c, MIXER_JACKET_IN);
const coaterAir = plus(COATER_AT, COATER_AIR_IN);
const cartonerAir = plus(CARTONER_AT, CARTONER_AIR_IN);
const GEL_Z = 8;
const GEL_HDR_Y = -186;
const COAT_Y = -66;
const mixIn = (c: At): Vec3 => plus(c, MIXER_IN);
const mixOut = (c: At): Vec3 => plus(c, MIXER_OUT);
const feedIn = plus(FEED_AT, FEED_IN);
const branchX = (c: At): number => mixIn(c)[0] - 8;
/** Header to a mixer's side nozzle: up at the header, south at nozzle height, then east into it. */
const inlet = (c: At): Vec3[] => {
  const n = mixIn(c);
  const x = branchX(c);
  return [[x, GEL_HDR_Y, GEL_Z], [x, GEL_HDR_Y, n[2]], [x, n[1], n[2]], n];
};
/** A lane point, and the drop from it to shoe height. */
const onLane = (name: keyof typeof LANE_Y, x: number): Vec3[] => [
  [x, LANE_Y[name], LANE_Z],
  [x, LANE_Y[name], LOW],
];
/**
 * North at height `z` to a nozzle at `to`, rising or dropping to its height there and turning into it
 * from the east.
 */
const intoFromEast = (x: number, to: Vec3, z = LOW): Vec3[] =>
  z === to[2] ? [[x, to[1], z], to] : [[x, to[1], z], [x, to[1], to[2]], to];
/**
 * The west-end services (kettle, mixers, coater) leave their lanes at lane height and enter the hall
 * through the raised service-entry panel in its front wall; the hot water climbs to `HW_Z` first to
 * cross over the chilled-water lane.
 */
const HW_Z = 24;
/**
 * Where a branch's low leg north is cut in two: the part from here on crosses under the farther
 * lanes and paints before them; the drop and elbow at its own lane paint after the farther lanes.
 */
const splitY = (name: keyof typeof LANE_Y): number => LANE_Y[name] - 4;

const KETTLE_HW_X = -328;
const KETTLE_PW_X = -321;
const MIX_X = -362;
const MIX_TEE_Y = -74;
const unitB = unitInlet(ROOM_B);
const unitA = unitInlet(ROOM_A);

/**
 * Paint order runs farthest first: the air yard, the low tails that cross under the lanes, then the
 * lanes from the far air lane to the near hot-water lane, then gas and gel.
 */
const ROUTES: readonly PipeRoute[] = [
  {
    id: "air:ac1",
    medium: "air",
    r: 1.8,
    pts: [ac1, [ac1[0], AIR_Y, ac1[2]], [ac1[0], AIR_Y, LOW], [ac2[0], AIR_Y, LOW]],
  },
  {
    id: "air:hdr",
    medium: "air",
    r: 1.8,
    pts: [
      [ac2[0], AIR_Y, LOW],
      [recIn[0] - 12, AIR_Y, LOW],
      [recIn[0] - 12, recIn[1], LOW],
      [recIn[0] - 12, recIn[1], recIn[2]],
      recIn,
    ],
  },
  {
    id: "air:ac2",
    medium: "air",
    r: 1.8,
    pts: [ac2, [ac2[0], AIR_Y, ac2[2]], [ac2[0], AIR_Y, LOW]],
  },
  {
    id: "chw:roomA:tail",
    medium: "coolant",
    r: 2.2,
    pts: [[unitA[0], splitY("chw"), LOW], unitA],
  },
  {
    id: "chw:roomB:tail",
    medium: "coolant",
    r: 2.2,
    pts: [[unitB[0], splitY("chw"), LOW], unitB],
  },
  {
    id: "airuse:main",
    medium: "air",
    r: 1.8,
    pts: [
      recOut,
      [recOut[0], recOut[1] - 10, recOut[2]],
      [recOut[0], recOut[1] - 10, LOW],
      [recOut[0], LANE_Y.air, LOW],
      [recOut[0], LANE_Y.air, LANE_Z],
    ],
  },
  {
    id: "airuse:coater",
    medium: "air",
    r: 1.8,
    pts: [
      [recOut[0], LANE_Y.air, LANE_Z],
      [coaterAir[0], LANE_Y.air, LANE_Z],
      [coaterAir[0], coaterAir[1] + 12, LANE_Z],
      [coaterAir[0], coaterAir[1] + 12, LOW],
      coaterAir,
    ],
  },
  {
    id: "airuse:packing",
    medium: "air",
    r: 1.8,
    pts: [[recOut[0], LANE_Y.air, LANE_Z], ...onLane("air", cartonerAir[0]), cartonerAir],
  },
  {
    id: "pw:main",
    medium: "pw",
    r: 1.8,
    pts: [
      pwOut,
      [pwOut[0] + 10, pwOut[1], pwOut[2]],
      [pwOut[0] + 10, pwOut[1], LOW],
      [pwOut[0] + 10, LANE_Y.pw, LOW],
      [pwOut[0] + 10, LANE_Y.pw, LANE_Z],
      [KETTLE_PW_X, LANE_Y.pw, LANE_Z],
      ...intoFromEast(KETTLE_PW_X, kettlePw, LANE_Z),
    ],
  },
  {
    id: "chw:main",
    medium: "coolant",
    r: 2.2,
    pts: [
      chOut,
      [chOut[0], CHW_YARD.y, chOut[2]],
      [chOut[0], CHW_YARD.y, LANE_Z],
      [CHW_YARD.x, CHW_YARD.y, LANE_Z],
      [CHW_YARD.x, LANE_Y.chw, LANE_Z],
      ...onLane("chw", unitA[0]),
      [unitA[0], splitY("chw"), LOW],
    ],
  },
  {
    id: "chw:mix",
    medium: "coolant",
    r: 2.2,
    pts: [[MIX_X, LANE_Y.chw, LANE_Z], ...intoFromEast(MIX_X, jacket(mixB), LANE_Z)],
  },
  {
    id: "chw:mix0",
    medium: "coolant",
    r: 2.2,
    pts: [
      [MIX_X, MIX_TEE_Y, LANE_Z],
      [jacket(mixA)[0] + 10, MIX_TEE_Y, LANE_Z],
      ...intoFromEast(jacket(mixA)[0] + 10, jacket(mixA), LANE_Z),
    ],
  },
  {
    id: "chw:roomB",
    medium: "coolant",
    r: 2.2,
    pts: [...onLane("chw", unitB[0]), [unitB[0], splitY("chw"), LOW]],
  },
  {
    id: "hw:main",
    medium: "heat",
    r: 2.2,
    pts: [
      blrOut,
      [blrOut[0], blrOut[1], blrOut[2] + 8],
      [HW_DROP_X, blrOut[1], blrOut[2] + 8],
      [HW_DROP_X, blrOut[1], LANE_Z],
      [HW_DROP_X, LANE_Y.hw, LANE_Z],
      [KETTLE_HW_X, LANE_Y.hw, LANE_Z],
      [KETTLE_HW_X, LANE_Y.hw, HW_Z],
      ...intoFromEast(KETTLE_HW_X, kettleHw, HW_Z),
    ],
  },
  {
    id: "gas:in",
    medium: "gas",
    r: 1.6,
    pts: [[gasIn[0] - 6, gasIn[1], 0], [gasIn[0] - 6, gasIn[1], gasIn[2]], gasIn],
  },
  {
    id: "gas:out",
    medium: "gas",
    r: 1.6,
    pts: [
      gasOut,
      [gasOut[0] + 8, gasOut[1], gasOut[2]],
      [gasOut[0] + 8, GAS_RUN_Y, gasOut[2]],
      [burnerIn[0] + 9, GAS_RUN_Y, gasOut[2]],
      [burnerIn[0] + 9, burnerIn[1], gasOut[2]],
      [burnerIn[0] + 9, burnerIn[1], burnerIn[2]],
      burnerIn,
    ],
  },
  {
    id: "gel:kettle",
    medium: "gel",
    r: 1.6,
    pts: [kettleOut, [kettleOut[0], GEL_HDR_Y, GEL_Z], [branchX(mixB), GEL_HDR_Y, GEL_Z]],
  },
  { id: "gel:in1", medium: "gel", r: 1.6, pts: inlet(mixB) },
  {
    id: "gel:hdr",
    medium: "gel",
    r: 1.6,
    pts: [
      [branchX(mixB), GEL_HDR_Y, GEL_Z],
      [branchX(mixA), GEL_HDR_Y, GEL_Z],
    ],
  },
  { id: "gel:in0", medium: "gel", r: 1.6, pts: inlet(mixA) },
  {
    id: "gel:out0",
    medium: "gel",
    r: 1.6,
    pts: [mixOut(mixA), [mixOut(mixA)[0], COAT_Y, feedIn[2]], [mixOut(mixB)[0], COAT_Y, feedIn[2]]],
  },
  {
    id: "gel:out1",
    medium: "gel",
    r: 1.6,
    pts: [mixOut(mixB), [mixOut(mixB)[0], COAT_Y, feedIn[2]]],
  },
  {
    id: "gel:coat",
    medium: "gel",
    r: 1.6,
    pts: [[mixOut(mixB)[0], COAT_Y, feedIn[2]], [feedIn[0], COAT_Y, feedIn[2]], feedIn],
  },
  {
    id: "gel:suction",
    medium: "gel",
    r: 1.4,
    pts: [plus(FEED_AT, FEED_OUT), plus(COATER_AT, COATER_SUCTION_IN)],
  },
];

/** Plan distance from `p` to the segment `a`-`b`. */
function planDistance(p: readonly [number, number], a: Vec3, b: Vec3): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

/** Where `p` stands clear of every other route's run and of the bends of its own. */
const clearAt = (p: readonly [number, number], own: PipeRoute): boolean =>
  ROUTES.every((r) =>
    r.pts.every((b, i) => {
      const a = r.pts[i - 1];
      if (!a) return true;
      if (r === own) return Math.hypot(b[0] - p[0], b[1] - p[1]) > 8;
      return planDistance(p, a, b) > 6;
    }),
  );

/**
 * Supports along every level run of a route up to `SUPPORT_Z`: a stanchion every `EVERY` units,
 * kept clear of crossings and bends. A shoe-height run sits on short saddles.
 */
const EVERY = 44;
/** Level legs up to here stand on stanchions: the lanes, the services inside the hall and the gel runs. */
const SUPPORT_Z = 30;
const supportsOf = (route: PipeRoute): PipePost[] => {
  const out: PipePost[] = [];
  route.pts.forEach((b, i) => {
    const a = route.pts[i - 1];
    if (!a || a[2] !== b[2] || b[2] > SUPPORT_Z) return;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = len < 20 ? 0 : Math.max(1, Math.round(len / EVERY));
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1);
      const p: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (!clearAt(p, route)) continue;
      out.push(b[2] <= LOW ? [p[0], p[1], b[2] - 2.4, b[2], 0] : [p[0], p[1], route.r, b[2], 0]);
    }
  });
  return out;
};

const POSTS: readonly PipePost[] = ROUTES.flatMap(supportsOf);

/** Sleeves where a line passes the hall's front wall: [x, height, pipe radius]. */
export const WALL_SLEEVES: readonly (readonly [number, number, number])[] = ROUTES.flatMap((r) =>
  r.pts.flatMap((b, i) => {
    const a = r.pts[i - 1];
    if (!a || a[0] !== b[0] || (a[1] - FRONT_Y) * (b[1] - FRONT_Y) >= 0) return [];
    return [[a[0], a[2], r.r] as const];
  }),
);

/** The raised service-entry panel in the front wall the lane-height lines pass: [x0, x1, height]. */
export const SERVICE_ENTRY: readonly [number, number, number] = (() => {
  const high = WALL_SLEEVES.filter(([, z]) => z >= LANE_Z);
  const xs = high.map(([x]) => x);
  return [
    Math.min(...xs) - 10,
    Math.max(...xs) + 10,
    Math.max(...high.map(([, z, r]) => z + r)) + 6,
  ] as const;
})();

/** Service connections the floor shows a line rising from: [x, y, pipe radius]. */
export const SERVICE_FEET: readonly (readonly [number, number, number])[] = [
  [gasIn[0] - 6, gasIn[1], 1.6],
];

export const PIPE_LAYOUT: PipeLayout = { z: 10, flanged: true, routes: ROUTES, posts: POSTS };
