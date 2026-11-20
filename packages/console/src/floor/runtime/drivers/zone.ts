import { iso } from "@/floor/kit/iso";
import type { Vec3 } from "@/floor/kit/types";
import { $$, fade, nums, setAttr } from "../dom";
import { type Particle, pool } from "../fx-kit";
import { clamp01 } from "../math";
import { assetOf, type DriverScene, type MachineDriver } from "./driver";

const STREAKS = 10;
const FALL = 17;
const TRAVEL = 0.55;

export function createZoneDriver(
  scene: DriverScene,
  storeys: readonly string[],
  airOf: (assetId: string) => number,
): MachineDriver {
  const { svg, P, feed } = scene;
  const lit = $$(svg, "[data-occ]").map((el) => ({
    el,
    id: storeys[Number(el.dataset.occ)] ?? assetOf(el),
  }));
  const drums = $$(svg, "[data-diffuser]").map((el) => ({
    id: assetOf(el),
    at: nums(el.dataset.diffuser),
    streaks: pool(el, STREAKS, "path", "cr-stream") as readonly Particle[],
    phase: 0,
  }));
  return {
    draw(dt, _t, enabled) {
      for (const l of lit) setAttr(l.el, "data-on", feed.num(l.id, "occupied") > 0 ? "" : null);
      const calm = scene.reducedMotion();
      for (const d of drums) {
        const pu = clamp01(airOf(d.id));
        d.phase = (d.phase + pu * TRAVEL * dt) % 1;
        const [x = 0, y = 0, z = 0, r = 0] = d.at;
        for (const [i, p] of d.streaks.entries()) {
          if (!enabled || calm || pu < 0.02 || p.seed > 0.25 + pu) {
            fade(p.el, "0");
            continue;
          }
          const s = (d.phase + p.seed * 3.1) % 1;
          const dx = ((i + 0.5) / STREAKS - 0.5) * 2 * (r - 1.5);
          const dy = (p.seed - 0.5) * 8;
          const top = z - 0.5 - s * FALL;
          const from: Vec3 = [x + dx, y + dy, top];
          const to: Vec3 = [x + dx, y + dy, top - 3];
          const [ax, ay] = iso(from, P);
          const [bx, by] = iso(to, P);
          setAttr(
            p.el,
            "d",
            `M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`,
          );
          fade(p.el, (Math.sin(Math.PI * s) * 0.5).toFixed(2));
        }
      }
    },
    bar() {
      return undefined;
    },
  };
}
