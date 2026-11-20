import { WASH_TRAY_TOP } from "@/floor/geometry/wash";
import { iso, lineOnTop, translateAlong } from "@/floor/kit/iso";
import { type BeltGeom, type BeltState, beltOf, PITCH } from "./belts";
import { $, $$, fade, make, nums, setAttr } from "./dom";
import { PRESSED_H } from "./press-cell";
import type { FloorScene } from "./scene";
import { LANE_PART, workpiece } from "./shapes";

export function readBeltGeoms(svg: SVGSVGElement): BeltGeom[] {
  return $$(svg, "[data-belt]").map((g) => ({
    id: g.dataset.belt ?? "",
    x0: +(g.dataset.x0 ?? 0),
    x1: +(g.dataset.x1 ?? 0),
    y0: +(g.dataset.y0 ?? 0),
    y1: +(g.dataset.y1 ?? 0),
    z: +(g.dataset.z ?? 0),
  }));
}

const HOOD: ReadonlyMap<string, readonly [number, number]> = new Map([["wash", [-152, -106]]]);
const EXIT = -108;
const EYE_AT = 129;

interface Pooled {
  readonly back: SVGGElement;
  readonly front: SVGGElement;
}
interface BeltView {
  readonly b: BeltState;
  readonly cleats: SVGElement | null;
  readonly pool: readonly Pooled[];
}

interface BeltsRender {
  draw(t: number): boolean;
}

export function createBeltsRender(scene: FloorScene, belts: readonly BeltState[]): BeltsRender {
  const { svg, P } = scene;
  const K = P.scale;
  const views: BeltView[] = belts.map((b) => {
    const g = $(svg, `[data-belt="${b.id}"]`);
    const backLayer = g ? $(g, "[data-parts-back]") : null;
    const frontLayer = $(svg, `[data-parts-front="${b.id}"]`);
    const part = workpiece(LANE_PART, b.z, b.id === "test" ? PRESSED_H : 5, P);
    const pool = Array.from({ length: 7 }, () => {
      const back = make("g", {});
      const front = make("g", {});
      back.innerHTML = front.innerHTML = part;
      back.style.display = front.style.display = "none";
      backLayer?.append(back);
      frontLayer?.append(front);
      return { back, front };
    });
    return { b, cleats: g ? $(g, "[data-cleats]") : null, pool };
  });

  const flaps = $(svg, "[data-flaps]");
  const knife = $(svg, "[data-airknife]");
  const knifeAt = nums(knife?.dataset.airknife);
  const knifePs = Array.from({ length: 10 }, (_, i) => ({
    el: make("circle", { class: "sf-hiss", style: "display:none" }, knife),
    seed: (i * 0.618) % 1,
  }));
  const dripBox = $(svg, "[data-drips]");
  const drips = Array.from({ length: 10 }, (_, i) => ({
    el: make(
      "ellipse",
      { class: "sf-drip-w", rx: "0.4", ry: "0.7", style: "display:none" },
      dripBox,
    ),
    seed: (i * 0.382) % 1,
  }));
  const eye = $(svg, '[data-eye="test"]');

  function drawWashExit(t: number, still: boolean): void {
    const wash = beltOf(belts, "wash");
    if (!wash) return;
    let push = 0;
    for (const it of wash.items) push = Math.max(push, Math.exp(-(((it.x - EXIT) / 3.2) ** 2)));
    let d = "";
    for (let i = 0; i < 7; i++) {
      const y = 6.2 + i * 3.25;
      const sway = push * 3.4 + Math.sin(t * 6 + i) * 0.12;
      const [x0, y0] = iso([EXIT, y, 33.2], P);
      const [x1, y1] = iso([EXIT + sway, y, 24.6 + push * 1.2], P);
      d += `M${x0.toFixed(2)} ${y0.toFixed(2)}L${x1.toFixed(2)} ${y1.toFixed(2)}`;
    }
    setAttr(flaps, "d", d);
    const wet = wash.items.filter((i) => i.x > EXIT && i.x < EXIT + 12);
    drips.forEach((p, k2) => {
      const it = wet[k2 % Math.max(1, wet.length)];
      if (!it || still) {
        fade(p.el, "0");
        return;
      }
      const ph = (t * 1.4 + p.seed) % 1;
      const z = 24 - ph * ph * (24 - WASH_TRAY_TOP);
      const [x, y] = iso([it.x - 3 + p.seed * 6, 10 + ((p.seed * 7) % 1) * 12, z], P);
      p.el.setAttribute("cx", x.toFixed(1));
      p.el.setAttribute("cy", y.toFixed(1));
      fade(p.el, ((1 - (it.x - EXIT) / 12) * 0.85).toFixed(2));
    });
    const blow = wash.items.some((i) => Math.abs(i.x - (knifeAt[0] ?? 0)) < 4.5) && !still;
    for (const p of knifePs) {
      if (!blow) {
        fade(p.el, "0");
        continue;
      }
      const ph = (t * 3 + p.seed) % 1;
      const [x, y] = iso(
        [
          (knifeAt[0] ?? 0) - 1 - ph * 5,
          (knifeAt[1] ?? 0) - 11 + p.seed * 22,
          (knifeAt[2] ?? 0) - ph * 6,
        ],
        P,
      );
      p.el.setAttribute("cx", x.toFixed(1));
      p.el.setAttribute("cy", y.toFixed(1));
      p.el.setAttribute("r", ((0.4 + ph * 1.4) * K * 0.5).toFixed(2));
      fade(p.el, (Math.sin(Math.PI * ph) * 0.4).toFixed(2));
    }
  }

  return {
    draw(t) {
      const still = scene.reducedMotion();
      drawWashExit(t, still);
      let eyeOn = false;
      for (const { b, cleats, pool } of views) {
        let d = "";
        for (let x = b.x0 + 2 + b.phase; x < b.x1 - 1; x += PITCH)
          d += lineOnTop([x, b.y0 + 0.6], [x, b.y1 - 0.6], b.z, P);
        setAttr(cleats, "d", d);
        const hood = HOOD.get(b.id);
        pool.forEach((p, k) => {
          const it = b.items[k];
          const show = !!it;
          let dy = 0;
          let dz = 0;
          if (it?.push) {
            const u = Math.max(0, (it.push - 0.3) / 0.7);
            dy = Math.min(1, u * 1.6) * 24;
            dz = u > 0.62 ? -(((u - 0.62) / 0.38) ** 2) * 16 : 0;
          }
          const tr = it ? translateAlong(P, [it.x, dy, dz]) : "";
          const inBack = show && !!hood && it.x < hood[0];
          const inFront = show && (!hood || it.x > hood[1]);
          if (tr) {
            p.back.setAttribute("transform", tr);
            p.front.setAttribute("transform", tr);
          }
          p.back.style.display = inBack ? "" : "none";
          p.front.style.display = inFront ? "" : "none";
          if (b.id === "test" && it && !it.push && Math.abs(it.x - EYE_AT) < 5) eyeOn = true;
        });
      }
      setAttr(eye, "data-on", eyeOn ? "" : null);
      return eyeOn;
    },
  };
}
