/**
 * Utility skids, each around its floor centre: the compressed air system (a vertical receiver with
 * its pressure gauge, condensate drain and the refrigerated dryer with its dew-point gauge beside it) and the purified water
 * system (storage tank with level tube, RO rack, UV unit and the loop pump). Hooks: `data-sight`,
 * `data-uv`, `data-ro` (membrane housings), `data-agit` (loop pump coupling), `data-condensate` and `data-airleak` anchors.
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec2, Vec3 } from "../kit/types";
import { couplingHook, hcyl, sightTubeSvg } from "./patch-parts";

const RR = 11;
const RH = 52;

export const RECEIVER_PLAN: Plan = { x: -RR - 2, y: -RR - 2, w: RR * 2 + 34, d: RR * 2 + 6, r: 3 };
export const RECEIVER_IN: Vec3 = [-RR - 5, 0, 17.3];
export const RECEIVER_OUT: Vec3 = [0, -RR - 5, 44];

export function receiverSvg(K: Kit, id: string): string {
  const { slab, cyl, k, P, L } = K;
  const out: string[] = [];
  for (const [x, y] of K.byDepth(k.circleRing(0, 0, RR - 3, 3)))
    out.push(cyl(x, y, 1.4, 0, 8, { tone: "mid" }, 10));
  out.push(
    cyl(0, 0, RR, 8, RH - 8, {
      tone: "hi",
      inner: L(k.sideArc(0, 0, RR, RH - 10, P, 30), { tone: "faint" }),
    }),
  );
  out.push(
    cyl(0, 0, RR - 2, RH, 3, { tone: "hi" }, 30),
    cyl(0, 0, RR - 6, RH + 3, 2, { tone: "hi" }, 24),
  );
  out.push(
    cyl(0, 0, 2, RH + 5, 4, { tone: "mid" }, 12),
    cyl(0, 0, 3, RH + 9, 1.5, { tone: "mid" }, 14),
  );
  out.push(
    hcyl(K, "x", [-RR - 4.4, 0, 17.3], 1.6, 6, { tone: "mid" }),
    hcyl(K, "x", [-RR - 4.4, 0, 17.3], 2.6, 1, { tone: "mid" }),
  );
  out.push(
    hcyl(K, "y", [0, -RR - 4.4, 44], 1.6, 6, { tone: "mid" }),
    hcyl(K, "y", [0, -RR - 4.4, 44], 2.6, 1, { tone: "mid" }),
  );
  out.push(cyl(RR * 0.5, RR * 0.6, 1, 2, 5, { tone: "mid" }, 8));
  out.push(`<g data-condensate="${RR * 0.5},${RR * 0.6 + 1},3"></g>`);
  out.push(`<g data-airleak="0,${-RR - 7},44"></g>`);
  out.push(
    slab({ x: RR * 0.55, y: RR * 0.55, w: 3, d: 2, r: 0.3 }, 28, 4, { tone: "mid" }, 2, 0.2),
  );
  out.push(K.dial(`${id}:p`, RR * 0.6 + 2, RR * 0.6 + 2, 32, 3.4));
  const dryer: Plan = { x: RR + 6, y: -9, w: 18, d: 18, r: 1 };
  out.push(slab(dryer, 0, 30, { tone: "mid" }, 2, 0.4));
  const vents: string[] = [];
  for (let z = 8; z < 26; z += 2.2) vents.push(`M${dryer.x + 3} ${-z}H${dryer.x + dryer.w - 3}`);
  out.push(`<g transform="${K.front(dryer.y + dryer.d)}">${L(vents.join(""), { tone: "lo" })}</g>`);
  out.push(K.andon(id, dryer.x + 4, dryer.y + 4, 30));
  out.push(K.dial(`${id}:dew`, dryer.x + dryer.w - 5, dryer.y + 5, 30, 3));
  out.push(K.hmi(id, dryer.y + dryer.d, dryer.x + 2, dryer.x + dryer.w - 2, 2, 7));
  return out.join("");
}

const TR = 14;
const TH = 50;

export const WATER_PLAN: Plan = { x: -TR - 2, y: -TR - 4, w: TR * 2 + 66, d: TR * 2 + 10, r: 3 };
export const WATER_LOOP_OUT: Vec3 = [TR + 60, 7, 13];

export function waterSkidSvg(K: Kit, id: string): string {
  const { slab, cyl, k, P, L } = K;
  const out: string[] = [];
  out.push(
    slab({ x: TR + 4, y: -TR - 2, w: 58, d: TR * 2 + 4, r: 1 }, 0, 3, { tone: "mid" }, 2, 0.3),
  );
  out.push(
    cyl(0, 0, TR, 0, TH, {
      tone: "hi",
      inner: L(k.sideArc(0, 0, TR, TH - 10, P, 30), { tone: "faint" }),
    }),
  );
  out.push(
    cyl(0, 0, TR - 2, TH, 3, { tone: "hi" }, 30),
    cyl(0, 0, 2, TH + 3, 4, { tone: "mid" }, 12),
  );
  out.push(sightTubeSvg(K, TR * 0.72, TR * 0.72, 6, TH - 4, "pw", "tank_level_pct", 100));
  for (let i = 0; i < 3; i++)
    out.push(
      `<g data-ro="${i}">${hcyl(K, "x", [TR + 8, -8 + i * 7, 14 + (i % 2) * 6], 2.6, 30, { tone: "hi", className: "pf-membrane" })}</g>`,
    );
  out.push(slab({ x: TR + 6, y: -12, w: 3, d: 24, r: 0.3 }, 3, 22, { tone: "mid" }, 2, 0.2));
  out.push(slab({ x: TR + 38, y: -12, w: 3, d: 24, r: 0.3 }, 3, 22, { tone: "mid" }, 2, 0.2));
  for (const x of [TR + 45, TR + 53])
    out.push(slab({ x, y: -8, w: 2, d: 4, r: 0.3 }, 3, 22 - 2.4 - 3, { tone: "mid" }, 2, 0.2));
  out.push(hcyl(K, "x", [TR + 44, -6, 22], 2.4, 12, { tone: "hi" }));
  const glow = (x: number): Vec2 => K.at([x, -6 + 1.7, 22 + 1.7]);
  out.push(`<path class="pf-uv" data-uv="" d="${K.k.pathOf([glow(TR + 45), glow(TR + 55)])}"/>`);
  out.push(slab({ x: TR + 44, y: 2, w: 16, d: 10, r: 0.6 }, 3, 6, { tone: "mid" }, 2, 0.3));
  out.push(hcyl(K, "x", [TR + 46, 7, 13], 3.6, 7, { tone: "mid" }));
  out.push(couplingHook([TR + 50, 7, 13], 3.7, "x", 3, "loop_pump_speed_pct", 100));
  out.push(hcyl(K, "x", [TR + 53, 7, 13], 4.2, 3, { tone: "mid" }));
  out.push(
    hcyl(K, "x", [TR + 56, WATER_LOOP_OUT[1], WATER_LOOP_OUT[2]], 1.8, 4, { tone: "mid" }),
    hcyl(K, "x", [TR + 59, WATER_LOOP_OUT[1], WATER_LOOP_OUT[2]], 2.8, 1, { tone: "mid" }),
  );
  out.push(K.andon(id, TR + 8, -TR, 3));
  out.push(K.hmi(id, TR + 2, TR + 18, TR + 36, 4, 12));
  return out.join("");
}
