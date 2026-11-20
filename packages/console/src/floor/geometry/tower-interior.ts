import type { Kit } from "../kit/kit";
import type { Vec3 } from "../kit/types";
import { CHASE_Y, ceilZ, chaseBackSvg, chaseXs, FLOOR_Z, SUPPLY_Y } from "./tower";

const BOX = { w: 16, d: 10, h: 4 } as const;
const HUNG = 18;
const COLLAR_H = 1.8;
export const DIFFUSER_XS: readonly (readonly number[])[] = [
  [-190, -100],
  [-120, -65],
  [-120, -204],
];
const AHU_BOX = { x: -24, y: SUPPLY_Y, w: 16, d: 14, h: 12, top: 32 } as const;
const RBOX = { w: 10, d: 8, h: 4 } as const;

export const SUP_HDR_Y = -262;
export const RET_HDR_Y = -264.4;
export const SUPPLY_HDR_DZ = 5.5;
export const RETURN_HDR_DZ = 1.5;
export const HDR_R = 1.1;
export const TAIL_R = 1;
export const RAD_W = 28;
export const RAD_XS = [-282, -246, -210, -174, -138, -102] as const;
export const RAD_Z0 = 11;
const RAD_H = 8.5;
export const HDR_WEST = -292;

export const diffuserPort = (x: number, f: number): Vec3 => [
  x,
  SUPPLY_Y,
  ceilZ(f) - HUNG + COLLAR_H,
];
export const ahuPort: Vec3 = [AHU_BOX.x, AHU_BOX.y, AHU_BOX.top + COLLAR_H];
export const returnPort = (f: number): Vec3 => [chaseXs(f)[1], CHASE_Y, ceilZ(f) - HUNG + COLLAR_H];

function diffuserSvg(
  K: Kit,
  x: number,
  y: number,
  w: number,
  d: number,
  h: number,
  top: number,
  ceil: number,
  hook: boolean,
): string {
  const { k, P, L, D, slab, cyl, at } = K;
  const bottom = top - h;
  const rods = [
    [x - w / 2 + 1.5, y - d / 2 + 1.5],
    [x + w / 2 - 1.5, y - d / 2 + 1.5],
    [x - w / 2 + 1.5, y + d / 2 - 1.5],
    [x + w / 2 - 1.5, y + d / 2 - 1.5],
  ].map(([rx = 0, ry = 0]) => cyl(rx, ry, 0.5, top, ceil - top, { tone: "lo", crease: "none" }, 8));
  const slats = [0.3, 0.55, 0.8]
    .map((f) =>
      k.segment(
        [x - w / 2 + 1.5, y + d / 2, bottom + h * f],
        [x + w / 2 - 1.5, y + d / 2, bottom + h * f],
        P,
      ),
    )
    .join("");
  const dots: Vec3[] = [];
  for (let i = 0; i < 6; i++)
    dots.push([x - w / 2 + 2 + (i * (w - 4)) / 5, y + d / 2, bottom + 1.2]);
  return [
    ...rods,
    slab(
      { x: x - w / 2, y: y - d / 2, w, d, r: 0.8 },
      bottom,
      h,
      { tone: "mid", inner: L(slats, { tone: "faint" }) },
      2,
      0.3,
    ),
    cyl(x, y, Math.min(5.2, d / 2 - 1.2), top, COLLAR_H, { tone: "mid" }, 24),
    D(
      dots.map((p) => at(p)),
      { size: 0.3 },
    ),
    hook ? `<g data-diffuser="${x},${y},${bottom},${w / 2}"></g>` : "",
  ].join("");
}

const supplyBoxSvg = (K: Kit, x: number, f: number): string =>
  diffuserSvg(K, x, SUPPLY_Y, BOX.w, BOX.d, BOX.h, ceilZ(f) - HUNG, ceilZ(f), true);

export const ahuBoxSvg = (K: Kit): string =>
  diffuserSvg(
    K,
    AHU_BOX.x,
    AHU_BOX.y,
    AHU_BOX.w,
    AHU_BOX.d,
    AHU_BOX.h,
    AHU_BOX.top,
    ceilZ(0),
    true,
  );

const returnBoxSvg = (K: Kit, f: number): string =>
  diffuserSvg(K, chaseXs(f)[1], CHASE_Y, RBOX.w, RBOX.d, RBOX.h, ceilZ(f) - HUNG, ceilZ(f), false);

function radiatorSvg(K: Kit, x: number, z0: number): string {
  const { k, P, L, slab } = K;
  const bottom = z0 + RAD_Z0;
  const top = bottom + RAD_H;
  const y = -265;
  const ribs = Array.from({ length: 7 }, (_, i) =>
    k.segment([x + 3.5 + i * 3.5, y + 3.6, bottom + 1], [x + 3.5 + i * 3.5, y + 3.6, top - 1], P),
  ).join("");
  return [
    ...[x + 5, x + RAD_W - 5].map((bx) =>
      slab({ x: bx - 1, y: -265, w: 2, d: 0.9, r: 0.2 }, bottom + 2, 4, { tone: "lo" }, 2, 0),
    ),
    slab(
      { x, y, w: RAD_W, d: 3.6, r: 0.5 },
      bottom,
      RAD_H,
      { tone: "mid", inner: L(ribs, { tone: "faint" }) },
      2,
      0.3,
    ),
  ].join("");
}

function capSvg(K: Kit, y: number, z: number): string {
  const { G, P, S } = K;
  const F = G.frameAlong([HDR_WEST, y, z], [-1, 0, 0]);
  return S(G.disc(0, 1.4, HDR_R + 0.7, F, P), { tone: "mid" });
}

function deskSvg(K: Kit, x: number, y: number, z0: number, f: number): string {
  const { slab, cyl, front } = K;
  const w = 22;
  const d = 8;
  const top = z0 + 8;
  const out = [
    slab({ x: x + 0.8, y: y + 0.6, w: 1.2, d: d - 1.2, r: 0.2 }, z0, 8, { tone: "lo" }, 2, 0),
    slab({ x: x + w - 2, y: y + 0.6, w: 1.2, d: d - 1.2, r: 0.2 }, z0, 8, { tone: "lo" }, 2, 0),
    slab({ x, y, w, d, r: 0.6 }, top, 1.4, { tone: "mid" }, 2, 0.3),
    cyl(x + w / 2, y + d * 0.4, 1.1, top + 1.4, 2.4, { tone: "lo", crease: "none" }, 10),
    slab(
      { x: x + w / 2 - 4.2, y: y + d * 0.4 - 0.5, w: 8.4, d: 1, r: 0.3 },
      top + 3.8,
      5.4,
      { tone: "lo" },
      2,
      0,
    ),
  ];
  const sy = y + d * 0.4 + 0.5;
  out.push(
    `<g transform="${front(sy)}"><path class="bd-win" data-occ="${f}" d="M${x + w / 2 - 3.6} ${-(top + 4.2)}h7.2v${-4.4}h-7.2Z"/></g>`,
  );
  return out.join("");
}

function chairSvg(K: Kit, x: number, y: number, z0: number): string {
  const { slab, cyl } = K;
  return [
    cyl(x, y, 3, z0, 0.8, { tone: "lo" }, 14),
    cyl(x, y, 0.6, z0 + 0.8, 3.6, { tone: "lo", crease: "none" }, 8),
    cyl(x, y, 3.2, z0 + 4.4, 1.4, { tone: "mid" }, 16),
    slab({ x: x - 3, y: y + 2.6, w: 6, d: 0.9, r: 0.3 }, z0 + 5.6, 5.4, { tone: "mid" }, 2, 0.2),
  ].join("");
}

function bay(K: Kit, x: number, z0: number, f: number): string {
  const { slab } = K;
  return [
    deskSvg(K, x, -249, z0, f),
    deskSvg(K, x + 25, -249, z0, f),
    slab({ x: x + 22.6, y: -249.5, w: 1, d: 7, r: 0.2 }, z0 + 1.2, 12, { tone: "mid" }, 2, 0.2),
    chairSvg(K, x + 11, -239.6, z0),
    chairSvg(K, x + 36, -239.6, z0),
  ].join("");
}

function lobbySvg(K: Kit, z0: number): string {
  const { slab, cyl } = K;
  const out: string[] = [];
  const x = -250;
  out.push(
    slab({ x, y: -251, w: 46, d: 8, r: 1 }, z0, 10, { tone: "mid" }, 3, 0.4),
    slab({ x: x + 36, y: -243, w: 10, d: 7, r: 1 }, z0, 10, { tone: "mid" }, 3, 0.4),
    slab({ x: x - 0.8, y: -251.8, w: 47.6, d: 9.6, r: 1 }, z0 + 10, 1.4, { tone: "mid" }, 3, 0.2),
    slab({ x: x + 35.2, y: -243.8, w: 11.6, d: 8.6, r: 1 }, z0 + 10, 1.4, { tone: "mid" }, 3, 0.2),
  );
  for (const bx of [-170, -144])
    out.push(
      slab({ x: bx, y: -250, w: 20, d: 6, r: 0.8 }, z0 + 3.2, 3, { tone: "mid" }, 2, 0.3),
      slab({ x: bx, y: -252, w: 20, d: 2, r: 0.4 }, z0 + 6.2, 6, { tone: "mid" }, 2, 0.2),
      cyl(bx + 2.4, -245.4, 0.9, z0, 3.2, { tone: "lo", crease: "none" }, 8),
      cyl(bx + 17.6, -245.4, 0.9, z0, 3.2, { tone: "lo", crease: "none" }, 8),
    );
  return out.join("");
}

export function interiorSvg(K: Kit, f: number): string {
  const z0 = FLOOR_Z[f] ?? 0;
  const out: string[] = RAD_XS.map((x) => radiatorSvg(K, x, z0));
  out.push(capSvg(K, SUP_HDR_Y, z0 + SUPPLY_HDR_DZ), capSvg(K, RET_HDR_Y, z0 + RETURN_HDR_DZ));
  const xs = DIFFUSER_XS[f] ?? [];
  out.push(chaseBackSvg(K, f));
  for (const x of xs) out.push(supplyBoxSvg(K, x, f));
  out.push(returnBoxSvg(K, f));
  if (f === 0) out.push(lobbySvg(K, z0));
  else for (const x of xs) out.push(bay(K, x - 23.5, z0, f));
  return out.join("");
}
