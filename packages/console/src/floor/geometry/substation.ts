import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { tube } from "./line-parts";

const PIPE_R = 1.8;
const FRAME_Y = 4;
const PACK_Y0 = -14;
const NOZZLE_X = [-5, 5] as const;
const NOZZLE_Z = [10, 26] as const;
export const SUB_WALL = 30;
const ENTRY_Z = [26, NOZZLE_Z[0]] as const;
const SEC_X = 13;
const POST_X = 17.5;
const WALL_FLANGE = 2.2;
const TRESTLE_Y = -SUB_WALL + 4;

export const SUB_PRIMARY: readonly [Vec3, Vec3] = [
  [NOZZLE_X[0], 28, NOZZLE_Z[1]],
  [NOZZLE_X[0], 28, NOZZLE_Z[0]],
];
export const SUB_PLAN: Plan = { x: -16, y: -24, w: 34, d: 54, r: 2 };

export function substationSvg(K: Kit, id: string): string {
  const { k, G, P, at, S, L, D, slab, cyl, hmi, screws, faceRule } = K;
  const out: string[] = [];
  out.push(slab({ x: -14, y: -22, w: 30, d: 50, r: 2 }, 0, 3, { tone: "lo" }, 3, 0.4));
  out.push(screws(k.corners({ x: -14, y: -22, w: 30, d: 50 }, 2.4), 3));

  out.push(
    slab({ x: -1.2, y: PACK_Y0 - 6, w: 2.4, d: 3, r: 0.4 }, 3, 36, { tone: "mid" }, 2, 0.2),
    slab(
      { x: -1.4, y: PACK_Y0 - 6, w: 2.8, d: FRAME_Y - PACK_Y0 + 9, r: 0.4 },
      36,
      2.6,
      { tone: "mid" },
      2,
      0.2,
    ),
  );
  out.push(slab({ x: -10, y: PACK_Y0 - 3, w: 20, d: 3, r: 0.6 }, 3, 33, { tone: "mid" }, 2, 0.3));
  const plates: string[] = [];
  for (let y = PACK_Y0 + 0.8; y < FRAME_Y - 0.4; y += 0.9)
    plates.push(k.segment([9, y, 6], [9, y, 33], P));
  out.push(
    S(k.slabOf({ x: -9, y: PACK_Y0, w: 18, d: FRAME_Y - PACK_Y0, r: 0.4 }, 5, 29, P, 2, 0.2), {
      tone: "lo",
      inner: L(plates.join(""), { tone: "faint" }),
    }),
  );
  const grime = (
    [
      [9.1, PACK_Y0 + 0.4, 6],
      [9.1, FRAME_Y - 0.4, 6],
      [9.1, FRAME_Y - 0.4, 33],
      [9.1, PACK_Y0 + 0.4, 33],
    ] as const
  ).map((p) => at(p));
  out.push(`<path class="sf-grime" data-foul="" style="opacity:0" d="${k.pathOf(grime, true)}"/>`);
  out.push(slab({ x: -11, y: FRAME_Y, w: 22, d: 3.4, r: 0.6 }, 3, 35, { tone: "mid" }, 2, 0.3));
  const face = FRAME_Y + 3.4;
  out.push(
    D(
      [-10.4, 10.4].flatMap((x) => [7, 31].map((z) => at([x, face, z]))),
      { size: 0.5 },
    ),
  );
  for (const x of NOZZLE_X)
    for (const z of NOZZLE_Z) {
      const F = G.frameAlong([x, face, z], [0, 1, 0]);
      out.push(
        S(G.disc(0, 2.2, PIPE_R + 0.2, F, P), { tone: "mid" }),
        S(G.disc(2.2, 3, PIPE_R + 1.4, F, P), { tone: "mid" }),
      );
    }
  const nz = (i: 0 | 1, j: 0 | 1): Vec3 => [NOZZLE_X[i], face + 3, NOZZLE_Z[j]];

  const [supEnd, retEnd] = SUB_PRIMARY;
  out.push(
    tube(K, [supEnd, nz(0, 1)], PIPE_R, "mid", 3, "heat"),
    tube(K, [nz(0, 0), retEnd], PIPE_R, "mid", 3, "heatret"),
  );
  for (const p of [supEnd, retEnd]) {
    const F = G.frameAlong([p[0], p[1] - 1.6, p[2]], [0, 1, 0]);
    out.push(S(G.disc(0, 1.6, PIPE_R + 1.2, F, P), { tone: "mid" }));
  }
  const [vx, , vz] = supEnd;
  const vy = 18;
  const FV = G.frameAlong([vx, vy - 4, vz], [0, 1, 0]);
  out.push(
    S(G.disc(0, 1, PIPE_R + 1.4, FV, P), { tone: "mid" }),
    S(
      G.solidOf(
        [
          [1, 2.6],
          [2.6, 3.6, 1],
          [5.4, 3.6, 1],
          [7, 2.6],
        ],
        FV,
        P,
      ),
      { tone: "mid" },
    ),
    S(G.disc(7, 8, PIPE_R + 1.4, FV, P), { tone: "mid" }),
    cyl(vx, vy, 1.2, vz + 3, 4, { tone: "mid", crease: "none" }, 12),
    cyl(vx, vy, 4.4, vz + 7, 2, { tone: "mid" }, 24),
    cyl(vx, vy, 4.8, vz + 9, 5, { tone: "mid", crease: "lo" }, 28),
  );
  const lamp = at([vx + 4.8, vy, vz + 11.5]);
  out.push(
    `<path class="iso-line" data-tone="lit" data-valve="${vx},${vy + 3},${vz + 14},4" data-ret="${retEnd[0]},${retEnd[1] - 4},${retEnd[2] + 2}" d=""/>`,
    `<circle class="sb-act" data-act="" cx="${lamp[0].toFixed(2)}" cy="${lamp[1].toFixed(2)}" r="0.6"/>`,
  );

  const pumpAt: Vec3 = [NOZZLE_X[1], face + 14, NOZZLE_Z[1]];
  const flange = (x: number, z: number): string => {
    const F = G.frameAlong([x, -SUB_WALL, z], [0, 1, 0]);
    return (
      S(G.disc(0, 1.2, PIPE_R + 2.6, F, P), { tone: "mid" }) +
      S(G.disc(1.2, WALL_FLANGE, PIPE_R + 1.4, F, P), { tone: "mid" })
    );
  };
  const post = (x: number, z: number): string =>
    cyl(x, TRESTLE_Y, 2.4, 0, 1, { tone: "lo" }, 18) +
    cyl(x, TRESTLE_Y, 0.9, 1, z - PIPE_R - 2.6, { tone: "mid", crease: "none" }, 12) +
    cyl(x, TRESTLE_Y, 1.8, z - PIPE_R - 1.6, 1, { tone: "mid" }, 16);
  const wall = -SUB_WALL + WALL_FLANGE;
  out.push(
    flange(SEC_X, ENTRY_Z[0]),
    flange(SEC_X, ENTRY_Z[1]),
    post(SEC_X, ENTRY_Z[1]),
    post(POST_X, ENTRY_Z[0]),
    slab(
      { x: SEC_X - 1, y: TRESTLE_Y - 0.9, w: POST_X - SEC_X + 1.9, d: 1.8, r: 0.3 },
      ENTRY_Z[0] - PIPE_R - 1.6,
      1,
      { tone: "mid" },
      2,
      0,
    ),
    tube(
      K,
      [nz(1, 1), pumpAt, [SEC_X, pumpAt[1], ENTRY_Z[0]], [SEC_X, wall, ENTRY_Z[0]]],
      PIPE_R,
      "mid",
      4,
      "heat",
      [true, false],
    ),
    tube(
      K,
      [
        nz(1, 0),
        [NOZZLE_X[1], face + 16, NOZZLE_Z[0]],
        [SEC_X, face + 16, NOZZLE_Z[0]],
        [SEC_X, wall, ENTRY_Z[1]],
      ],
      PIPE_R,
      "mid",
      4,
      "heatret",
      [true, false],
    ),
  );
  out.push(cyl(pumpAt[0], pumpAt[1], 3.6, NOZZLE_Z[1] - 3, 6, { tone: "mid" }, 24));
  out.push(cyl(pumpAt[0], pumpAt[1], 3, NOZZLE_Z[1] + 3, 7, { tone: "mid", crease: "lo" }, 24));
  out.push(
    `<path class="iso-line" data-tone="lo" data-spin="sub" data-at="${pumpAt[0]},${pumpAt[1]},${NOZZLE_Z[1] + 10}" data-radius="2.4" d=""/>`,
  );

  out.push(slab({ x: -14, y: 10, w: 6, d: 8, r: 0.6 }, 3, 22, { tone: "mid" }, 2, 0.3));
  out.push(hmi(id, 18, -13.6, -8.4, 8, 21));
  out.push(faceRule(18, -13.6, 4, 5, 2));
  return out.join("");
}
