/**
 * Dispensing booth: a downflow booth open to the front, with its HEPA plenum and fan on the roof, a
 * weighing scale with the batch drum on it, a bench at the back and the operator at the scale. Drawn
 * around its floor centre. Hooks: `data-downflow` (the air curtain region), `data-operator`,
 * `data-haze` (where powder hangs), `data-boothfan` (the plenum fan) and `data-scale` (the drum on
 * the scale, raised as it fills).
 */
import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";
import { consoleSvg, operatorSvg } from "./patch-parts";

const W = 34;
const D = 25;
const H = 62;
const ROOF = 7;

export const BOOTH_PLAN: Plan = { x: -W - 1, y: -D - 1, w: W * 2 + 2, d: D * 2 + 8, r: 2 };

export function boothSvg(K: Kit, id: string): string {
  const { k, P, L, slab, cyl, screws } = K;
  const out: string[] = [];
  const panel = (plan: Plan, z0: number, h: number) =>
    slab(plan, z0, h, { tone: "mid", className: "cr-white" }, 2, 0.3);
  out.push(slab({ x: -W, y: -D, w: W * 2, d: D * 2, r: 1 }, 0, 1, { tone: "lo" }, 2, 0));
  out.push(panel({ x: -W, y: -D, w: W * 2, d: 3, r: 0.5 }, 0, H));
  out.push(panel({ x: -W, y: -D, w: 3, d: D * 2, r: 0.5 }, 0, H));
  const grille: string[] = [];
  for (let x = -W + 8; x < W - 6; x += 4)
    grille.push(k.segment([x, -D + 3.1, 8], [x, -D + 3.1, 18], P));
  out.push(L(grille.join(""), { tone: "lo" }));
  out.push(
    slab({ x: -W + 4, y: -D + 4, w: 24, d: 10, r: 0.6 }, 17, 2, { tone: "mid" }, 2, 0.2),
    slab({ x: -W + 5, y: -D + 5, w: 2, d: 2, r: 0.3 }, 0, 17, { tone: "lo" }, 2, 0),
    slab({ x: -W + 25, y: -D + 5, w: 2, d: 2, r: 0.3 }, 0, 17, { tone: "lo" }, 2, 0),
  );
  out.push(
    slab({ x: -6, y: -8, w: 20, d: 16, r: 1 }, 1, 3, { tone: "mid" }, 2, 0.3),
    `<g data-scale="4,0,4">${cyl(4, 0, 6, 4, 13, { tone: "hi" }, 22)}${cyl(4, 0, 6.4, 17, 1.4, { tone: "mid" }, 22)}</g>`,
  );
  out.push(operatorSvg(K, -12, 10, "data-operator"));
  out.push(`<g data-haze="0,0,22"></g>`);
  out.push(
    `<path class="pf-downflow" data-downflow="${-W + 6},${W - 6},${-D + 6},${D - 2},${H - 2},6" d=""/>`,
  );
  out.push(panel({ x: W - 3, y: -D, w: 3, d: D * 2, r: 0.5 }, 0, 10));
  out.push(slab({ x: W - 3, y: -D, w: 3, d: 3, r: 0.4 }, 10, H - 10, { tone: "mid" }, 2, 0.2));
  out.push(slab({ x: W - 3, y: D - 3, w: 3, d: 3, r: 0.4 }, 10, H - 10, { tone: "mid" }, 2, 0.2));
  out.push(
    `<g transform="${k.sideMatrix([W, D], 0, P, "right")}"><path class="cr-glass" d="M3 -10H${D * 2 - 3}V${-(H - 2)}H3Z"/></g>`,
  );
  out.push(slab({ x: -W - 0.5, y: D - 3, w: 3, d: 3, r: 0.4 }, 0, H, { tone: "mid" }, 2, 0.2));
  const roof: Plan = { x: -W - 1, y: -D - 1, w: W * 2 + 2, d: D * 2 + 2, r: 1 };
  const louvres: string[] = [];
  for (let z = H + 1.5; z < H + ROOF - 1; z += 1.6) louvres.push(`M${-W + 2} ${-z}H${W - 2}`);
  out.push(
    roofSvg(K, roof),
    `<g transform="${K.front(D + 1)}">${L(louvres.join(""), { tone: "faint" })}</g>`,
  );
  for (const x of [-20, 0, 20])
    out.push(slab({ x: x - 8, y: -18, w: 16, d: 24, r: 1 }, H + ROOF, 3, { tone: "mid" }, 2, 0.3));
  out.push(cyl(20, 14, 7, H + ROOF, 4, { tone: "mid" }, 28));
  out.push(L(k.ring(20, 14, 6, H + ROOF + 4, P, 28), { tone: "lo" }));
  out.push(
    `<path class="iso-line" data-tone="mid" data-boothfan="20,14,${H + ROOF + 4},5.6" d=""/>`,
  );
  out.push(K.dial(`${id}:dp`, -6, 14, H + ROOF, 4));
  out.push(K.andon(id, -24, 14, H + ROOF));
  out.push(screws(k.corners(roof, 2), H + ROOF));
  out.push(consoleSvg(K, id, D + 6, 14, 30, 20, 32));
  return out.join("");
}

function roofSvg(K: Kit, roof: Plan): string {
  return K.slab(roof, H, ROOF, { tone: "mid", className: "cr-white" }, 2, 0.4);
}
