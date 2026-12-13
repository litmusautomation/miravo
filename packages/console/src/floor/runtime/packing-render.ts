import { iso, slabOf, solidSvg, translateAlong } from "@/floor/kit/iso";
import { $, fade, make, setAttr } from "./dom";
import { smooth } from "./math";
import type { PackingState, ToteSlot } from "./packing";
import { TOTE } from "./packing";
import type { FloorScene } from "./scene";
import { workpiece } from "./shapes";

const SCRAP_AT: readonly (readonly [number, number, number])[] = [
  [162, 37, 0],
  [167.6, 38.4, 0],
  [163.4, 40.6, 0],
  [168.8, 36.6, 1],
  [161.8, 39, 1],
  [166, 41, 1],
  [164.6, 37.4, 2],
  [169, 40, 2],
  [162.6, 40.8, 2],
  [166.4, 38.6, 3],
];
const AMR_SHIFT = 55;
const LED_FULL = "M246 4H258V4.6H246Z";
const LED_LOW = "M246 4H249V4.6H246Z";
const SCAN_AT = [272, 17.5, -14] as const;
const SCAN_R = 22;
const SCAN_HALF = 0.9;

interface PackingRender {
  draw(scrap: number | undefined, amrFaults: readonly string[], t: number, still: boolean): void;
}

export function createPackingRender(
  scene: FloorScene,
  state: PackingState,
  slots: readonly ToteSlot[],
): PackingRender {
  const { svg, P } = scene;
  const pusherG = $(svg, '[data-move="pusher"]');
  const pusherRod = $(svg, '[data-rod="pusher"]');
  const toteBody = $(svg, "[data-tote]");
  const toteBox = toteBody ? $(toteBody, "[data-tote-parts]") : null;
  const toteOver = $(svg, "[data-tote-over]");
  const fullBody = $(svg, "[data-tote-full]");
  const fullBox = fullBody ? $(fullBody, "[data-tote-parts]") : null;
  const amrG = $(svg, "[data-amr]");
  const amrBox = make(
    "g",
    { transform: translateAlong(P, [AMR_SHIFT, 0, 0]) },
    amrG ? $(amrG, "[data-tote-parts]") : null,
  );
  const amrTote = $(svg, "[data-tote-amr]");
  const amrLed = $(svg, "[data-amr-led]");
  const scanField = make("path", { class: "sf-scan" }, amrG);
  const scanBeam = make("path", { class: "sf-scan-beam" }, amrG);
  const fieldD = (() => {
    const pts = Array.from({ length: 13 }, (_, i) => {
      const a = -SCAN_HALF + (i / 12) * 2 * SCAN_HALF;
      return iso(
        [SCAN_AT[0] + Math.cos(a) * SCAN_R, SCAN_AT[1] + Math.sin(a) * SCAN_R, SCAN_AT[2]],
        P,
      );
    });
    const [ax, ay] = iso(SCAN_AT, P);
    return `M${ax.toFixed(1)} ${ay.toFixed(1)}${pts.map(([x, y]) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join("")}Z`;
  })();
  const scrapBox = $(svg, "[data-scrap]");

  const scrapParts = SCRAP_AT.map(([x, y, l]) => {
    const g = make("g", { class: "sf-part" }, scrapBox);
    g.innerHTML = workpiece({ x, y, w: 5, d: 3.6, r: 0.6 }, 5.4 + l * 1.6, 2.4, P);
    return g;
  });
  const toteParts = slots.map((s) => {
    const markup = workpiece({ x: s.cx, y: s.cy, w: TOTE.w, d: TOTE.d, r: 0.8 }, s.z, TOTE.h, P);
    const g = make("g", { class: "sf-part" }, toteBox);
    g.innerHTML = markup;
    const loaded = [fullBox, amrBox].map((box) => {
      const part = make("g", { class: "sf-part" }, box);
      part.innerHTML = markup;
      return part;
    });
    return { filling: g, loaded };
  });
  let wasSwap = false;
  let loadedCount = 0;

  return {
    draw(scrap, amrFaults, t, still) {
      const { swap, lane, amr } = state;
      setAttr(fullBody, "data-on", swap.t >= 0 || lane.has ? "" : null);
      if (swap.t >= 0) {
        const out = smooth(Math.min(1, swap.t / 1.1));
        const inn = smooth(Math.max(0, Math.min(1, (swap.t - 1.1) / 0.9)));
        fullBody?.setAttribute("transform", translateAlong(P, [out * 27, 0, 0]));
        const tr = translateAlong(P, [0, (1 - inn) * 44, 0]);
        const op = swap.t > 1.1 ? "1" : "0";
        for (const g of [toteBody, toteOver]) {
          g?.setAttribute("transform", tr);
          if (g) g.style.opacity = op;
        }
      } else if (wasSwap) {
        for (const g of [toteBody, toteOver]) {
          if (g) g.style.opacity = "";
          g?.removeAttribute("transform");
        }
      }
      wasSwap = swap.t >= 0;
      if (lane.has) {
        const progress = smooth(Math.max(0, Math.min(1, lane.t)));
        fullBody?.setAttribute("transform", translateAlong(P, [27 + progress * 28, 0, 0]));
      }

      amrG?.setAttribute("transform", translateAlong(P, [amr.at[0], amr.at[1], 0]));
      if (amrG)
        amrG.style.opacity = (1 - Math.max(0, Math.min(1, (amr.at[0] - 20) / 30))).toFixed(2);
      setAttr(amrTote, "data-on", amr.carrying ? "" : null);
      const lowBattery = amrFaults.includes("low_battery");
      const blocked = amrFaults.includes("nav_blocked");
      const blink = still || Math.sin(t * 6) > 0;
      setAttr(amrLed, "d", lowBattery ? LED_LOW : LED_FULL);
      setAttr(
        amrLed,
        "data-s",
        lowBattery || blocked
          ? blink
            ? "warn"
            : null
          : amrFaults.length
            ? "fault"
            : amr.leg < 0 && lane.has
              ? "warn"
              : "live",
      );
      setAttr(scanField, "d", blocked ? fieldD : "");
      fade(scanField, blocked ? (still ? "0.5" : (0.35 + 0.25 * Math.sin(t * 6)).toFixed(2)) : "0");
      let beam = "";
      if (blocked && !still) {
        const a = -SCAN_HALF + ((Math.sin(t * 2.4) + 1) / 2) * 2 * SCAN_HALF;
        const [ax, ay] = iso(SCAN_AT, P);
        const [bx, by] = iso(
          [SCAN_AT[0] + Math.cos(a) * SCAN_R, SCAN_AT[1] + Math.sin(a) * SCAN_R, SCAN_AT[2]],
          P,
        );
        beam = `M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`;
      }
      setAttr(scanBeam, "d", beam);
      if (scrap !== undefined)
        for (const [i, g] of scrapParts.entries()) setAttr(g, "data-on", i < scrap ? "" : null);
      for (const [i, part] of toteParts.entries()) {
        setAttr(part.filling, "data-on", i < state.count ? "" : null);
        if (loadedCount !== state.capacity)
          for (const g of part.loaded) setAttr(g, "data-on", i < state.capacity ? "" : null);
      }
      loadedCount = state.capacity;
      pusherG?.setAttribute("transform", translateAlong(P, [0, state.pusher.ext, 0]));
      if (pusherRod)
        pusherRod.innerHTML = solidSvg(
          slabOf({ x: 161.2, y: -4.4, w: 1.6, d: 1.2 + state.pusher.ext, r: 0.6 }, 25.6, 1.6, P, 2),
          { tone: "hi", crease: "none" },
        );
    },
  };
}
