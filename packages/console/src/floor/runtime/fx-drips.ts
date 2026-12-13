import { iso } from "@/floor/kit/iso";
import type { Projection, Vec3 } from "@/floor/kit/types";
import { fade, make, setAttr } from "./dom";
import { dot, pool } from "./fx-kit";
import { discPath } from "./shapes";

/** Drops falling from a leaking seal onto the floor below it, and the puddle they spread. */
export function createDrips(layer: Element) {
  const drops = pool(layer, 3, "ellipse", "tk-drip");
  const puddle = make("path", { class: "tk-puddle", d: "" }, layer);
  for (const d of drops) fade(d.el, "0");
  let age = 0;
  return {
    draw(on: boolean, dt: number, t: number, P: Projection, [x, y, z]: Vec3): void {
      age = on ? Math.min(age + dt, 90) : Math.max(0, age - dt * 0.5);
      const r = age > 0 ? 2 + 5 * (1 - Math.exp(-age / 12)) : 0;
      setAttr(puddle, "d", r ? discPath([x, y + 2], r, 0.6, P, 28) : "");
      for (const d of drops) {
        if (!on) {
          fade(d.el, "0");
          continue;
        }
        const ph = (t * 0.9 + d.seed) % 1;
        const [sx, sy] = iso([x, y, z - ph * ph * z], P);
        dot(d.el, sx, sy);
        d.el.setAttribute("rx", "0.5");
        d.el.setAttribute("ry", (0.45 + ph * 0.5).toFixed(2));
        fade(d.el, "0.9");
      }
    },
  };
}
