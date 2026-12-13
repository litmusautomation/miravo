/**
 * Site instruments, each around its floor centre: a power meter cabinet (its kWh pulse LED blinks
 * with the load), the diaphragm gas meter on its riser (an index wheel turns with the flow), the
 * environmental-monitoring cabinet (dP gauge, particle bar) and the weather mast (cup anemometer,
 * vane, rain gauge). Hooks: `data-ledpulse`, `data-index`, `data-cups`, `data-vane`, `data-rain`.
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { hcyl } from "./patch-parts";

export const METER_PLAN: Plan = { x: -11, y: -7, w: 22, d: 14, r: 1 };

export function meterCabinetSvg(K: Kit, id: string): string {
  const { slab, cyl } = K;
  const box: Plan = { x: -10, y: -6, w: 20, d: 10, r: 0.8 };
  const out = [
    slab({ x: -11, y: -7, w: 22, d: 12, r: 1 }, 0, 3, { tone: "lo" }, 2, 0.3),
    slab(box, 3, 34, { tone: "mid" }, 2, 0.4),
    K.faceRule(box.y + box.d, -7, 26, 9, 4),
    K.hmi(id, box.y + box.d, -7, 7, 10, 22),
  ];
  const [lx, ly] = K.at([5.5, box.y + box.d + 0.1, 30]);
  out.push(
    `<circle class="pf-led" data-ledpulse="" cx="${lx.toFixed(2)}" cy="${ly.toFixed(2)}" r="${(K.P.scale * 0.9).toFixed(2)}"/>`,
  );
  out.push(cyl(6, -2, 1.4, 37, 4, { tone: "mid" }, 10));
  return out.join("");
}

export const GAS_PLAN: Plan = { x: -12, y: -9, w: 24, d: 18, r: 1 };
export const GAS_IN: Vec3 = [-12, 0, 10];
export const GAS_OUT: Vec3 = [12, 0, 10];

export function gasMeterSvg(K: Kit, id: string): string {
  const { slab, cyl } = K;
  const out = [slab({ x: -8, y: -6, w: 16, d: 12, r: 0.6 }, 0, 4, { tone: "lo" }, 2, 0.2)];
  out.push(slab({ x: -7, y: -5, w: 14, d: 10, r: 1.2 }, 4, 18, { tone: "mid" }, 2, 0.5));
  out.push(
    slab({ x: -4, y: 5, w: 8, d: 0.8, r: 0.3 }, 13, 6, { tone: "lo", className: "sf-plate" }, 2, 0),
  );
  out.push(`<path class="iso-line" data-tone="lit" data-index="0,5.9,16,2.4" d=""/>`);
  for (const [x0, fx] of [
    [GAS_IN[0], GAS_IN[0]],
    [7, GAS_OUT[0] - 1],
  ] as const)
    out.push(
      hcyl(K, "x", [x0, 0, GAS_IN[2]], 1.3, 5, { tone: "mid" }),
      hcyl(K, "x", [fx, 0, GAS_IN[2]], 2.6, 1, { tone: "mid" }),
    );
  out.push(cyl(-4.5, 2.5, 1.4, 22, 3, { tone: "mid" }, 10), K.andon(id, 5, -3, 22));
  out.push(K.dial(`${id}:p`, -3, -2, 22, 2.4));
  return out.join("");
}

export const EMS_PLAN: Plan = { x: -18, y: -8, w: 36, d: 16, r: 1 };

export function emsSvg(K: Kit, id: string): string {
  const { slab } = K;
  const box: Plan = { x: -17, y: -6, w: 34, d: 10, r: 0.8 };
  return [
    slab({ x: -18, y: -7, w: 36, d: 12, r: 1 }, 0, 3, { tone: "lo" }, 2, 0.3),
    slab(box, 3, 36, { tone: "mid", className: "cr-white" }, 2, 0.4),
    `<g data-ems=""></g>`,
    K.hmi(id, box.y + box.d, -14, 4, 12, 30),
    K.dial(`${id}:dp`, 10, -1, 39, 3.6),
    K.andon(id, -12, -2, 39),
    K.faceRule(box.y + box.d, 7, 26, 8, 4),
    K.faceRule(box.y + box.d, 7, 18, 8, 4),
  ].join("");
}

/** The mast above its parapet clamp on the hall roof. */
const MAST_H = 44;

export const WEATHER_PLAN: Plan = { x: -10, y: -4, w: 20, d: 8, r: 1 };

export function weatherMastSvg(K: Kit, id: string): string {
  const { slab, cyl, k, P, L } = K;
  const out = [slab({ x: -8, y: -3, w: 16, d: 6, r: 0.6 }, 0, 3, { tone: "mid" }, 2, 0.3)];
  out.push(cyl(0, 0, 1.4, 3, MAST_H, { tone: "mid" }, 12));
  out.push(slab({ x: -9, y: -0.6, w: 18, d: 1.2, r: 0.2 }, MAST_H - 6, 1.2, { tone: "mid" }, 2, 0));
  out.push(
    cyl(-8, 0, 0.6, MAST_H - 6, 6, { tone: "mid" }, 8),
    cyl(8, 0, 0.6, MAST_H - 6, 3, { tone: "mid" }, 8),
  );
  out.push(`<path class="iso-line" data-tone="lit" data-cups="-8,0,${MAST_H},4" d=""/>`);
  out.push(`<path class="iso-line" data-tone="mid" data-vane="8,0,${MAST_H - 2},6" d=""/>`);
  out.push(cyl(0, 0, 2.4, MAST_H + 3, 2, { tone: "hi" }, 14));
  out.push(slab({ x: -3, y: 2, w: 6, d: 4, r: 0.4 }, 23, 10, { tone: "mid" }, 2, 0.2));
  out.push(
    cyl(5, 0, 2.8, 3, 10, { tone: "mid" }, 14),
    L(k.ring(5, 0, 2.2, 13, P, 14), { tone: "lo" }),
  );
  out.push(`<g data-rain="5,0,13"></g>`);
  out.push(K.andon(id, -5, 0, 3));
  out.push(K.hmi(id, 6, -2.4, 2.4, 24, 32));
  return out.join("");
}
