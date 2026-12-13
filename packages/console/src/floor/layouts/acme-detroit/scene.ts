import { CHILLER_SIDE_RETURN } from "../../geometry/chiller";
import { floorSlabSvg } from "../../geometry/floor-slab";
import { type PipeLayout, pipesSvg } from "../../geometry/pipes";
import { PUMP_RISER_FOOT, PUMP_SUCTION_FACE } from "../../geometry/pump";
import { walkwaySvg } from "../../geometry/walkway";
import { boxCorners, corners, fitProjection, lineOnTop } from "../../kit/iso";
import { kitFor } from "../../kit/kit";
import type { RobotSpec, Vec3 } from "../../kit/types";

export const width = 1000;
export const height = 555;
const floor = { x: -354, y: -295, w: 650, d: 392, r: 16 };
const bench = { x: -330, y: -37, w: 552, d: 112, r: 8 };
const cooling = { x: -259, y: -274, w: 252, d: 95, r: 7 };
const air = { x: 4, y: -267, w: 151, d: 82, r: 7 };
const power = { x: 166, y: -267, w: 113, d: 82, r: 7 };
const P = fitProjection(
  [
    ...boxCorners(floor, -21, -14),
    [-305, -14, 126],
    [-24, -6, 135],
    [-243, -266, 65],
    [268, -245, 76],
  ],
  width,
  height,
  { pad: 22, azimuth: 62 },
);
export const kit = kitFor(P);
export const ground =
  floorSlabSvg(kit, floor) +
  kit.screws(corners(floor, 12), -14) +
  kit.L([-142, -139, -95, -92].map((y) => lineOnTop([-348, y], [290, y], -14, P)).join(""), {
    className: "sf-aisle",
  }) +
  kit.L(
    Array.from({ length: 15 }, (_, i) =>
      lineOnTop([-310 + 40 * i, -289], [-310 + 40 * i, 91], -14, P),
    ).join(""),
    { className: "sf-joint" },
  ) +
  [cooling, air, power].map((p) => kit.plinth(p)).join("");
export const lineDeck = kit.plinth(bench) + walkwaySvg(kit, bench);

export const transfer = {
  id: "1",
  base: [-85, -13],
  shoulder: 20,
  L1: 38,
  L2: 34,
  tool: 12,
  vacuum: true,
  pick: [-126.5, 29, 29],
  place: [-70, 15, 29],
  home: [-84, 10, 53],
  part: [7, 10, 5],
  tuck: 10,
} as const satisfies RobotSpec;
export const pack = {
  id: "2",
  base: [198, -12],
  shoulder: 20,
  L1: 30,
  L2: 28,
  tool: 24,
  vacuum: true,
  pick: [176.8, 15, 24.6],
  home: [194, 6, 44],
  part: [7, 10, 3.6],
  tuck: 0,
} as const satisfies RobotSpec;

export const pumpAt: Vec3 = [-94, -232, 0];
export const pumpScale = 0.65;
const pumpPort = ([x, y, z]: Vec3): Vec3 => [
  pumpAt[0] + (x - 94) * pumpScale,
  pumpAt[1] + (y + 130) * pumpScale,
  z * pumpScale,
];
const suction = pumpPort(PUMP_SUCTION_FACE);
const riser = pumpPort(PUMP_RISER_FOOT);
const returnPort: Vec3 = [CHILLER_SIDE_RETURN[0] + 5, -232, 44];
const supply = 8;
const z = 2.2;
const routes: PipeLayout = {
  z,
  routes: [
    { id: "discharge", medium: "coolant", r: 1.8, pts: [riser, [riser[0], -232, 44], returnPort] },
    {
      id: "supply",
      medium: "coolant",
      r: 1.8,
      pts: [
        [-231, -200.4, 40],
        [-231, -188, 40],
        [-231, -188, supply],
        [-231, -165, supply],
      ],
    },
    {
      id: "rough-supply",
      medium: "coolant",
      r: 1.8,
      pts: [
        [-231, -165, supply],
        [-279, -165, supply],
        [-279, -22, supply],
      ],
    },
    {
      id: "finish-supply",
      medium: "coolant",
      r: 1.8,
      pts: [
        [-231, -165, supply],
        [-150, -165, supply],
        [-150, -22, supply],
      ],
    },
    {
      id: "return",
      medium: "coolant",
      r: 1.8,
      reverse: true,
      pts: [
        suction,
        [-56, -232, suction[2]],
        [-56, -232, z],
        [-56, -150, z],
        [-267, -150, z],
        [-267, -22, z],
      ],
    },
    {
      id: "finish-return",
      medium: "coolant",
      r: 1.8,
      reverse: true,
      pts: [
        [-138, -150, z],
        [-138, -22, z],
      ],
    },
    {
      id: "air",
      medium: "air",
      r: 1.2,
      pts: [
        [37, -212, 24],
        [37, -184, 24],
        [37, -184, z],
        [37, -162, z],
      ],
    },
    {
      id: "air-east",
      medium: "air",
      r: 1.2,
      pts: [
        [37, -162, z],
        [70, -162, z],
      ],
    },
    {
      id: "air-pack",
      medium: "air",
      r: 1.2,
      pts: [
        [70, -162, z],
        [198, -162, z],
        [198, -23, z],
      ],
    },
    {
      id: "air-transfer",
      medium: "air",
      r: 1.2,
      pts: [
        [37, -162, z],
        [-34, -162, z],
        [-34, -125, z],
        [-85, -125, z],
        [-85, -24, z],
      ],
    },
    {
      id: "air-press",
      medium: "air",
      r: 1.2,
      pts: [
        [70, -162, z],
        [70, -24, z],
      ],
    },
  ],
  posts: [
    ...[-279, -150].flatMap((x) => [-122, -62].map((y) => [x, y, 1.8, supply] as const)),
    [-231, -169, 1.8, supply],
    [-183, -165, 1.8, supply],
    [-199, -150, 1.8],
    [-103, -150, 1.8],
    ...[-267, -138].flatMap((x) => [-102, -53].map((y) => [x, y, 1.8] as const)),
    ...[-85, 70, 198].flatMap((x) => [-110, -66].map((y) => [x, y, 1.2] as const)),
    [-18, -162, 1.2],
    [123, -162, 1.2],
    [173, -162, 1.2],
  ],
};
export const pipes = pipesSvg(kit, routes, {
  layer: ([, y]) => (y < bench.y ? 0 : 1),
  glide: ([, y]) => y < bench.y - 2,
});
