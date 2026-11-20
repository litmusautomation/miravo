import { iso } from "@/floor/kit/iso";
import { $, fade, nums } from "../dom";
import { pool } from "../fx-kit";
import { clamp01 } from "../math";
import type { DriverScene } from "./driver";

interface Bubbles {
  draw(t: number): void;
}

const PLUME = 6;
const BURST = 0.9;

export function createBubbles(scene: DriverScene, rate: () => number): Bubbles {
  const { svg, P } = scene;
  const host = $(svg, "[data-bubbles]");
  const [z0 = 0, z1 = 0, ...xy] = nums(host?.dataset.bubbles);
  const diffusers = Array.from({ length: Math.floor(xy.length / 2) }, (_, i) => ({
    x: xy[i * 2] ?? 0,
    y: xy[i * 2 + 1] ?? 0,
    phase: (i * 0.618) % 1,
  }));
  const bubbles = host ? pool(host, diffusers.length * PLUME, "ellipse", "sf-bubble") : [];
  return {
    draw(t) {
      const lit = Math.ceil(diffusers.length * clamp01(rate()));
      const still = scene.reducedMotion();
      for (const [i, b] of bubbles.entries()) {
        const d = diffusers[Math.floor(i / PLUME)];
        if (!d || still || Math.floor(i / PLUME) >= lit) {
          fade(b.el, "0");
          continue;
        }
        const ph = (t * 0.4 + d.phase + (i % PLUME) / PLUME) % 1;
        const spread = 0.5 + 1.8 * ph;
        const x = d.x + spread * Math.sin(t * 2.1 + i * 1.9);
        const y = d.y + spread * Math.cos(t * 1.7 + i * 2.3);
        if (ph < BURST) {
          const [sx, sy] = iso([x, y, z0 + (ph / BURST) * (z1 - z0)], P);
          const r = 0.28 + 0.4 * ph;
          set(b.el, sx, sy, r, r);
          fade(b.el, (Math.min(1, ph * 10) * 0.9).toFixed(2));
        } else {
          const u = (ph - BURST) / (1 - BURST);
          const [sx, sy] = iso([x, y, z1], P);
          set(b.el, sx, sy, 0.9 + 2.6 * u, (0.9 + 2.6 * u) * 0.5);
          fade(b.el, ((1 - u) * 0.7).toFixed(2));
        }
      }
    },
  };
}

function set(el: SVGElement, cx: number, cy: number, rx: number, ry: number): void {
  el.setAttribute("cx", cx.toFixed(1));
  el.setAttribute("cy", cy.toFixed(1));
  el.setAttribute("rx", rx.toFixed(2));
  el.setAttribute("ry", ry.toFixed(2));
}
