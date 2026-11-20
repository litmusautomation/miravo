import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

const TOWER: Plan = { x: -300, y: -268, w: 290, d: 32, r: 0.6 };
export const FLOOR_Z = [4, 64, 124] as const;
export const ROOF_Z = 184;
export const SLAB = 4;
const WALL = 3;
const PARAPET = 6;

const CORE: Plan = { x: -334, y: -268, w: 34, d: 32, r: 0.6 };

export const ceilZ = (f: number): number => (FLOOR_Z[f + 1] ?? ROOF_Z) - SLAB;

export const PODIUM: Plan = {
  x: CORE.x - 3,
  y: TOWER.y - 3,
  w: TOWER.w + CORE.w + 3 + 7,
  d: TOWER.d + 3 + 8,
  r: 1.5,
};

const INNER: Plan = {
  x: TOWER.x + WALL,
  y: TOWER.y + WALL,
  w: TOWER.w - WALL,
  d: TOWER.d - WALL,
  r: 0,
};
export const EDGE_X = INNER.x + INNER.w;
const EDGE_Y = INNER.y + INNER.d;
const COLUMN_XS = [-247, -185, -123, -61, -13] as const;
const COLUMN_R = 2.2;
const EDGE = 2.6;
const BASE_Z = FLOOR_Z[0];

export const SUPPLY_Y = -247;
export const CHASE_Y = -255;
const BRANCH_DROP = 11;
export const branchZ = (f: number): number => ceilZ(f) - BRANCH_DROP;
export const RTU_XS = [-246, -162, -78] as const;
export const RTU_Y = -251;
export const RTU_SCALE = 0.8;
export const RTU_CURB = 3;
const RTU_HALF = [46 * RTU_SCALE, 20 * RTU_SCALE] as const;
export const chaseXs = (f: number): readonly [number, number] => [
  (RTU_XS[f] ?? 0) - 9,
  (RTU_XS[f] ?? 0) + 9,
];
const chasePlan = (f: number): Plan => {
  const [a, b] = chaseXs(f);
  return { x: a - 5, y: CHASE_Y - 4.5, w: b - a + 10, d: 9, r: 0.3 };
};
const passing = (f: number): number[] => RTU_XS.map((_, u) => u).filter((u) => u < f);
const KERB_H = 4;
const KERB_W = 1.6;
const POST_R = 0.6;

export function groundSvg(K: Kit): string {
  const { k, P, L, slab } = K;
  const seam = k.planOutline(
    { x: TOWER.x - 0.5, y: TOWER.y - 0.5, w: TOWER.w + 1, d: TOWER.d + 1, r: 0 },
    BASE_Z,
    P,
    2,
  );
  return slab(PODIUM, 0, BASE_Z, { tone: "mid", inner: L(seam, { tone: "faint" }) }, 4, 0.5);
}

export function towerShellSvg(K: Kit): string {
  const { k, P, L, S } = K;
  const h = ROOF_Z + PARAPET - BASE_Z;
  const seam = (f: number, a: readonly [number, number], b: readonly [number, number]): string =>
    k.segment([a[0], a[1], FLOOR_Z[f] ?? 0], [b[0], b[1], FLOOR_Z[f] ?? 0], P);
  const back: Plan = { x: TOWER.x, y: TOWER.y, w: TOWER.w, d: WALL, r: 0.3 };
  const west: Plan = { x: TOWER.x, y: TOWER.y + WALL, w: WALL, d: TOWER.d - WALL, r: 0.3 };
  const out = [
    S(k.slabOf(back, BASE_Z, h, P, 2, 0.3), {
      tone: "mid",
      inner: L(
        [1, 2]
          .map((f) => seam(f, [back.x, back.y + back.d], [back.x + back.w, back.y + back.d]))
          .join(""),
        { tone: "faint" },
      ),
    }),
    S(k.slabOf(west, BASE_Z, h, P, 2, 0.3), { tone: "mid" }),
    coreSvg(K),
  ];
  return out.join("");
}

function coreSvg(K: Kit): string {
  const { k, P, L, S, front } = K;
  const faceY = CORE.y + CORE.d;
  const cx = CORE.x + CORE.w / 2;
  const doors: string[] = [];
  const frames: string[] = [];
  for (const [f, z0] of FLOOR_Z.entries()) {
    for (const u0 of [cx - 8, cx + 0.4])
      doors.push(`<path class="cr-door" d="M${u0} ${-(z0 + 1)}h7.6v${-23}h-7.6Z"/>`);
    frames.push(`M${cx - 9} ${-z0}V${-(z0 + 25)}H${cx + 9}V${-z0}`);
    doors.push(`<path class="cr-grille" d="M${cx - 2.4} ${-(z0 + 28)}h4.8v${-2.4}h-4.8Z"/>`);
    if (f < FLOOR_Z.length - 1) frames.push(`M${CORE.x} ${-(ceilZ(f) + SLAB)}H${CORE.x + CORE.w}`);
  }
  return (
    S(k.slabOf(CORE, BASE_Z, ROOF_Z - BASE_Z, P, 2, 0.4), { tone: "mid" }) +
    `<g transform="${front(faceY)}">${doors.join("")}${L(frames.join(""), { tone: "lo" })}</g>`
  );
}

const PANES: readonly (readonly [number, number])[] = Array.from({ length: 6 }, (_, i) => [
  -284 + i * 36,
  -284 + i * 36 + 32,
]);
const SILL = 21;
const HEAD = 8;

export function windowsSvg(K: Kit, f: number): string {
  const { k, P, L, front } = K;
  const z0 = (FLOOR_Z[f] ?? 0) + SILL;
  const z1 = ceilZ(f) - HEAD;
  const pane = (u0: number, u1: number): string =>
    `<path class="bd-win bt-pane" data-occ="${f}" d="M${u0} ${-z1}H${u1}V${-z0}H${u0}Z"/>`;
  const frame = (u0: number, u1: number): string =>
    `M${u0 - 1} ${-(z0 - 1.6)}H${u1 + 1}M${(u0 + u1) / 2} ${-z1}V${-z0}`;
  const back = PANES.map(([u0, u1]) => pane(u0, u1)).join("");
  const frames = PANES.map(([u0, u1]) => frame(u0, u1)).join("");
  const wallFace = k.sideMatrix([TOWER.x + WALL, TOWER.y + TOWER.d], 0, P, "right");
  return (
    `<g transform="${front(TOWER.y + WALL)}">${back}${L(frames, { tone: "lo" })}</g>` +
    `<g transform="${wallFace}">${pane(4, 20)}${L(frame(4, 20), { tone: "lo" })}</g>`
  );
}

export function slabSvg(K: Kit, f: number): string {
  const { k, P, L, slab } = K;
  const z = (FLOOR_Z[f] ?? 0) - SLAB;
  const edge = k.segment(
    [INNER.x, INNER.y + INNER.d, z + 1.4],
    [INNER.x + INNER.w, INNER.y + INNER.d, z + 1.4],
    P,
  );
  const out = [slab(INNER, z, SLAB, { tone: "mid", inner: L(edge, { tone: "faint" }) }, 2, 0.4)];
  const z0 = FLOOR_Z[f] ?? 0;
  for (const u of passing(f)) {
    const kerb = chasePlan(u);
    out.push(
      slab({ ...kerb, d: KERB_W }, z0, KERB_H, { tone: "mid" }, 2, 0.2),
      slab({ ...kerb, w: KERB_W }, z0, KERB_H, { tone: "mid" }, 2, 0.2),
    );
  }
  return out.join("");
}

function chasePosts(K: Kit, u: number, f: number, side: "back" | "front"): string[] {
  const { cyl } = K;
  const p = chasePlan(u);
  const z0 = (FLOOR_Z[f] ?? 0) + KERB_H;
  const y = side === "back" ? p.y + POST_R + 0.4 : p.y + p.d - POST_R - 0.4;
  return [p.x + 0.8, p.x + p.w - 0.8].map((x) =>
    cyl(x, y, POST_R, z0, ceilZ(f) - z0, { tone: "mid", crease: "none" }, 8),
  );
}

export function chaseBackSvg(K: Kit, f: number): string {
  return passing(f)
    .flatMap((u) => chasePosts(K, u, f, "back"))
    .join("");
}

export function columnsSvg(K: Kit, f: number): string {
  const { cyl, slab } = K;
  const z0 = FLOOR_Z[f] ?? 0;
  const h = ceilZ(f) - z0;
  const y = EDGE_Y - EDGE;
  const out: string[] = COLUMN_XS.map((x) => cyl(x, y, COLUMN_R, z0, h, { tone: "mid" }, 14));
  out.push(cyl(EDGE_X - EDGE, -251, COLUMN_R, z0, h, { tone: "mid" }, 14));
  for (const u of passing(f)) {
    const kerb = chasePlan(u);
    out.push(
      slab(
        { ...kerb, y: kerb.y + kerb.d - KERB_W, d: KERB_W },
        z0,
        KERB_H,
        { tone: "mid" },
        2,
        0.2,
      ),
      slab(
        { ...kerb, x: kerb.x + kerb.w - KERB_W, w: KERB_W },
        z0,
        KERB_H,
        { tone: "mid" },
        2,
        0.2,
      ),
      ...chasePosts(K, u, f, "front"),
    );
  }
  return out.join("");
}

export function roofSvg(K: Kit): string {
  const { k, P, L, S, slab } = K;
  const seams = [0.25, 0.5, 0.75]
    .map((f) =>
      k.segment(
        [INNER.x + INNER.w * f, INNER.y, ROOF_Z],
        [INNER.x + INNER.w * f, INNER.y + INNER.d, ROOF_Z],
        P,
      ),
    )
    .join("");
  const y1 = INNER.y + INNER.d;
  const x1 = INNER.x + INNER.w;
  return [
    S(k.slabOf(INNER, ROOF_Z - SLAB, SLAB, P, 2, 0.4), {
      tone: "mid",
      inner: L(seams, { tone: "faint" }),
    }),
    slab(
      { x: INNER.x, y: y1 - EDGE, w: INNER.w, d: EDGE, r: 0.3 },
      ROOF_Z,
      PARAPET - 1,
      { tone: "mid" },
      2,
      0.3,
    ),
    slab(
      { x: x1 - EDGE, y: INNER.y, w: EDGE, d: INNER.d - EDGE, r: 0.3 },
      ROOF_Z,
      PARAPET - 1,
      { tone: "mid" },
      2,
      0.3,
    ),
    ...RTU_XS.map((x) =>
      slab(
        {
          x: x - RTU_HALF[0] - 1.5,
          y: RTU_Y - RTU_HALF[1] - 1.5,
          w: RTU_HALF[0] * 2 + 3,
          d: RTU_HALF[1] * 2 + 3,
          r: 0.6,
        },
        ROOF_Z,
        RTU_CURB,
        { tone: "mid" },
        2,
        0.2,
      ),
    ),
    slab(
      { x: CORE.x + 4, y: CORE.y + 8, w: CORE.w - 8, d: CORE.d - 16, r: 0.6 },
      ROOF_Z,
      14,
      { tone: "mid" },
      2,
      0.3,
    ),
  ].join("");
}
