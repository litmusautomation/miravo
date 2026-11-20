import type { Kit } from "../kit/kit";
import type { Vec3 } from "../kit/types";
import { tube } from "./line-parts";
import type { Flow } from "./pipes";

export const WASH_TRAY_TOP = 7.2;
const PUMP_X = -156;
const PUMP_Z = 4.8;
const PUMP_Y = 33.6;
const PUMP_DISCHARGE_Y = PUMP_Y + 4.4;
const HEADER_Z = 59;
const SUCTION: readonly Vec3[] = [
  [PUMP_X, 28.4, PUMP_Z],
  [PUMP_X, PUMP_Y + 2.4, PUMP_Z],
];
const FEED: readonly Vec3[] = [
  [PUMP_X, PUMP_DISCHARGE_Y, PUMP_Z + 4.2],
  [PUMP_X, PUMP_DISCHARGE_Y, HEADER_Z],
  [PUMP_X, 22, HEADER_Z],
  [-112, 22, HEADER_Z],
];
const SUCTION_R = 1.2;
const FEED_R = 1.6;
const FEED_BEND = 4;

/**
 * Glints for the spray loop. They ride in the washer's own `data-glints` groups, each drawn right
 * after its pipe, so the machine parts in front of a pipe still cover them.
 */
export function washFlows(K: Kit): Flow[] {
  const flow = (id: string, pts: readonly Vec3[], r: number, bend: number): Flow => ({
    id,
    medium: "water",
    r,
    path: K.G.fillet(pts, bend, 12, { P: K.P, tube: r }),
    reverse: false,
    capped: [true, true],
    slots: [],
    group: id,
  });
  return [flow("wash-suction", SUCTION, SUCTION_R, 2), flow("wash-spray", FEED, FEED_R, FEED_BEND)];
}

export function washSvg(K: Kit, id: string, robot: string): string {
  const { k, G, P, at, S, L, slab, cyl, hmi, andon, screws, conveyor } = K;
  const c = conveyor(-176, 92, 4, 24, 23);
  const hood = { x: -150, y: 0, w: 42, d: 32, r: 2 };
  const slots = [0, 1, 2, 3]
    .map((i) =>
      k.pathOf(
        k
          .roundedPlan({ x: hood.y + 6 + i * 5.4, y: 35, w: 1.8, d: 14, r: 0.9 }, 3)
          .map(([u, z]) => at([hood.x + hood.w, u, z])),
        true,
      ),
    )
    .join("");
  const tray = { x: -168, y: 5, w: 74, d: 22, r: 1 };
  const motorFrame = G.frameAlong([-98, 34.5, 10], [0, 1, 0]);
  const exit: Vec3[] = [
    [-108, 5, 24.2],
    [-108, 27, 24.2],
    [-108, 27, 33.4],
    [-108, 5, 33.4],
  ];
  return [
    slab(tray, 0, WASH_TRAY_TOP, { tone: "lo" }, 2, 0),
    `<path class="sf-void" d="${k.pathOf(
      k.roundedPlan(k.insetPlan(tray, 1), 2).map(([a, b]) => at([a, b, WASH_TRAY_TOP])),
      true,
    )}"/>`,
    `<path class="sf-water" d="${k.pathOf(
      k.roundedPlan(k.insetPlan(tray, 3), 2).map(([a, b]) => at([a, b, WASH_TRAY_TOP])),
      true,
    )}"/>`,
    c.back,
    c.belt,
    slab({ x: -85, y: 8, w: 4, d: 14, r: 0.3 }, 23.4, 0.6, { tone: "mid" }, 2, 0),
    `<g data-belt="wash" data-x0="-175" data-x1="-86" data-y0="4" data-y1="28" data-z="${c.top}"><path class="iso-line" data-tone="faint" data-cleats="" d=""/><g data-parts-back=""></g></g>`,
    `<g data-robot-late="1" data-asset="${robot}" class="sf-robot"></g>`,
    S(k.slabOf(hood, 24, 30, P, 3, 0.8), {
      tone: "mid",
      inner:
        L(k.sideSeam(hood, 43, P, 3) + k.sideSeam(hood, 27, P, 3), { tone: "faint" }) +
        L(slots, { tone: "lo" }),
    }),
    screws(k.corners(hood, 2.2), 54),
    cyl(
      -121,
      10,
      4,
      54,
      10,
      { tone: "mid", inner: L(k.sideArc(-121, 10, 4, 59, P, 24), { tone: "faint" }) },
      24,
    ),
    cyl(-121, 10, 5.2, 64, 1.6, { tone: "mid" }, 24),
    `<g data-steam="-121,10,66"></g>`,
    andon(id, -144, 6, 54),
    cyl(-128, 22, 1.4, 54, 4, { tone: "mid" }, 12),
    cyl(-117, 22, 1.4, 54, 4, { tone: "mid" }, 12),
    hmi(id, 32, -146, -112, 28, 49),
    `<path class="sf-void" d="${k.pathOf(
      exit.map((p) => at(p)),
      true,
    )}"/>`,
    `<path class="sf-flaps" data-flaps="" d=""/>`,
    slab({ x: -104, y: 0.4, w: 2, d: 2, r: 0.4 }, 27, 11, { tone: "mid" }, 2, 0),
    slab({ x: -104, y: 29.6, w: 2, d: 2, r: 0.4 }, 27, 11, { tone: "mid" }, 2, 0),
    S(
      G.solidOf(
        [
          [0, 1.3],
          [31.2, 1.3],
        ],
        G.frameAlong([-103, 0.4, 37.4], [0, 1, 0]),
        P,
      ),
      {
        tone: "mid",
        crease: "none",
      },
    ),
    `<g class="sf-fx" data-airknife="-103,16,35.4"></g>`,
    `<g data-parts-front="wash"></g>`,
    `<g class="sf-fx" data-drips=""></g>`,
    c.front,
    slab({ x: -103, y: 30.5, w: 10, d: 4, r: 0.8 }, 4, 12, { tone: "mid" }, 2, 0.3),
    S(
      G.solidOf(
        [
          [0, 3.6],
          [0.6, 4.2],
          [9, 4.2],
          [9.6, 3.6],
        ],
        motorFrame,
        P,
      ),
      {
        tone: "mid",
        inner: k.fadedSvg(
          G.ribsOf(G.frameAlong([-98, 34.5, 10], [0, 1, 0]), 0.6, 9, 4.2, 14, P, {
            fade: [0.1, 0.55],
            seams: true,
          }),
          { tone: "lo" },
        ),
      },
    ),
    S(G.disc(9.6, 11, 2.8, motorFrame, P), { tone: "mid" }),
    sprayPumpSvg(K),
  ].join("");
}

function sprayPumpSvg(K: Kit): string {
  const { k, G, P, S, D, slab, cyl, screws } = K;
  const F = G.frameAlong([PUMP_X, PUMP_Y, PUMP_Z], [0, 1, 0]);
  return [
    S(G.disc(0, 1.2, 2.2, G.frameAlong([PUMP_X, 27, PUMP_Z], [0, 1, 0]), P), { tone: "mid" }),
    tube(K, SUCTION, SUCTION_R, "mid", 2, "water", [false, false]),
    `<g data-glints="wash-suction"></g>`,
    slab({ x: PUMP_X - 5, y: PUMP_Y + 1, w: 10, d: 18, r: 0.8 }, 0, 1.2, { tone: "lo" }, 2, 0.3),
    screws(
      [
        [PUMP_X - 3.6, PUMP_Y + 2.4],
        [PUMP_X + 3.6, PUMP_Y + 2.4],
        [PUMP_X - 3.6, PUMP_Y + 17.6],
        [PUMP_X + 3.6, PUMP_Y + 17.6],
      ],
      1.2,
    ),
    S(G.disc(2.4, 6.4, 3.6, F, P), { tone: "mid", crease: "lo" }),
    S(G.disc(6.4, 8, 2.2, F, P), { tone: "mid" }),
    S(
      G.solidOf(
        [
          [8, 2.8],
          [8.4, 3.2],
          [16.4, 3.2],
          [16.8, 2.8],
        ],
        F,
        P,
      ),
      {
        tone: "mid",
        inner: k.fadedSvg(G.ribsOf(F, 8.4, 16.4, 3.2, 12, P, { fade: [0.1, 0.55], seams: true }), {
          tone: "lo",
        }),
      },
    ),
    S(G.disc(16.8, 18, 2.6, F, P), { tone: "mid" }),
    D(
      G.dotsOf(G.frameAlong([PUMP_X, PUMP_Y + 18, PUMP_Z], [0, 1, 0]), 0, 1.6, 6, P, { all: true }),
      {
        size: 0.35,
      },
    ),
    cyl(PUMP_X, PUMP_DISCHARGE_Y, 2.4, PUMP_Z + 3, 1.2, { tone: "mid" }, 20),
    tube(K, FEED, FEED_R, "mid", FEED_BEND, "water", [false, false]),
    `<g data-glints="wash-spray"></g>`,
    S(G.disc(0, 1.2, 2.2, G.frameAlong([-112, 22, HEADER_Z], [1, 0, 0]), P), { tone: "mid" }),
  ].join("");
}
