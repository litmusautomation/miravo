/**
 * The warehouse dock: the dock case counter (a scanner arch over the case conveyor with its pedestal
 * and QA lamp), staging pallets whose case layers the runtime shows, and the trailer at the dock door.
 * Hooks: `data-qa` (the release lamp), `data-pallet` layers (`<pallet>:<layer>`), `data-trailer`,
 * `data-dockdoor` (the roller door, `x,y0,y1,h`), `data-docklight`.
 */
import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";
import { consoleSvg } from "./patch-parts";

export const DOCK_PLAN: Plan = { x: -14, y: -16, w: 28, d: 36, r: 2 };

export function dockCounterSvg(K: Kit, id: string): string {
  const { slab, cyl } = K;
  const out: string[] = [];
  for (const y of [-14, 10])
    out.push(slab({ x: -3, y, w: 6, d: 4, r: 0.6 }, 0, 32, { tone: "mid" }, 2, 0.3));
  out.push(slab({ x: -4, y: -14, w: 8, d: 28, r: 0.8 }, 32, 5, { tone: "mid" }, 2, 0.3));
  out.push(cyl(0, 4, 2.4, 37, 2, { tone: "mid" }, 14));
  out.push(`<g class="pf-qa" data-qa="">${cyl(0, 4, 2.2, 39, 3.4, { tone: "mid" }, 14)}</g>`);
  out.push(K.andon(id, 5, 17.2, 27));
  out.push(consoleSvg(K, id, 18, -6, 6, 14, 26));
  return out.join("");
}

const PALLET_W = 20;
const PALLET_LAYERS = 5;
/** Height of the top of a pallet's case layer `lv`. */
export const palletLayerTop = (lv: number): number => 3.6 + lv * 5.6 + 5.2;

/** A staging pallet at its centre; each case layer is a hook group the runtime shows or hides. */
export function palletSvg(K: Kit, cx: number, cy: number, n: number): string {
  const { slab } = K;
  const base: Plan = { x: cx - PALLET_W / 2, y: cy - 8, w: PALLET_W, d: 16, r: 0.4 };
  const out = [
    slab(base, 0, 1.2, { tone: "lo" }, 2, 0),
    slab(base, 2.4, 1.2, { tone: "mid", className: "pf-pallet" }, 2, 0),
  ];
  for (const x of [base.x + 1, cx - 1, base.x + PALLET_W - 3])
    out.push(slab({ x, y: base.y, w: 2, d: 16, r: 0.2 }, 1.2, 1.2, { tone: "lo" }, 2, 0));
  for (let lv = 0; lv < PALLET_LAYERS; lv++)
    out.push(
      `<g class="sf-part" data-pallet="${n}:${lv}">${slab({ x: base.x + 0.5, y: base.y + 0.5, w: PALLET_W - 1, d: 15, r: 0.3 }, palletLayerTop(lv) - 5.2, 5.2, { tone: "hi", className: "pf-case" }, 2, 0.2)}</g>`,
    );
  return out.join("");
}

const PORTAL_HALF = 11;

/** One end portal of the staging hoist at `y`: two legs and a cross beam at height `h`, centred on `x`. */
export function hoistPortalSvg(K: Kit, x: number, y: number, h: number): string {
  const out: string[] = [];
  for (const lx of [x - PORTAL_HALF, x + PORTAL_HALF - 2])
    out.push(K.slab({ x: lx, y: y - 1, w: 2, d: 2, r: 0.3 }, 0, h, { tone: "mid" }, 2, 0.2));
  out.push(
    K.slab({ x: x - PORTAL_HALF, y: y - 1.2, w: PORTAL_HALF * 2, d: 2.4, r: 0.3 }, h, 3, {
      tone: "mid",
    }),
  );
  return out.join("");
}

/** The hoist's runway beam along y at `x`, hung under the portals' cross beams at height `h`. */
export function hoistBeamSvg(K: Kit, x: number, y0: number, y1: number, h: number): string {
  return K.slab({ x: x - 1.5, y: y0, w: 3, d: y1 - y0, r: 0.3 }, h - 3, 3, { tone: "mid" }, 2, 0.2);
}

/** The trailer backed up to the dock door, nose to the east. */
export function trailerSvg(K: Kit, t: Plan): string {
  const { slab, cyl } = K;
  const out = [`<g data-trailer="">`];
  for (const x of [t.x + 18, t.x + 30])
    for (const y of [t.y + 2, t.y + t.d - 6])
      out.push(slab({ x: x - 5, y, w: 10, d: 4, r: 2 }, 0, 10, { tone: "lo" }, 2, 0.6));
  const legX = t.x + t.w - 34;
  out.push(slab({ x: legX, y: t.y + 4, w: 2, d: 3, r: 0.3 }, 0, 12, { tone: "mid" }, 2, 0));
  out.push(slab({ x: legX, y: t.y + t.d - 7, w: 2, d: 3, r: 0.3 }, 0, 12, { tone: "mid" }, 2, 0));
  out.push(cyl(t.x + t.w - 4, t.y + t.d / 2, 1, 8, 4, { tone: "lo" }, 8));
  out.push(slab(t, 12, 44, { tone: "mid", className: "pf-trailer" }, 3, 0.6));
  out.push("</g>");
  return out.join("");
}

/** The roller door in the hall's east wall: its frame, and the curtain the runtime raises. */
export function dockDoorSvg(K: Kit, x: number, y0: number, y1: number, h: number): string {
  const { slab } = K;
  return (
    slab({ x: x - 1, y: y0 - 4, w: 5, d: 4, r: 0.4 }, 0, h, { tone: "mid" }, 2, 0.2) +
    slab({ x: x - 1, y: y1, w: 5, d: 4, r: 0.4 }, 0, h, { tone: "mid" }, 2, 0.2) +
    slab({ x: x - 1.5, y: y0 - 4, w: 6, d: y1 - y0 + 8, r: 0.6 }, h, 6, { tone: "mid" }, 2, 0.3) +
    `<path class="pf-curtain" data-dockdoor="${x + 2},${y0},${y1},${h}" d=""/>` +
    `<circle class="pf-docklight" data-docklight="" cx="${K.at([x + 4, y1 + 2, h - 6])[0].toFixed(2)}" cy="${K.at([x + 4, y1 + 2, h - 6])[1].toFixed(2)}" r="${(K.P.scale * 1.4).toFixed(2)}"/>`
  );
}
