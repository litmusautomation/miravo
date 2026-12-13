import { iso } from "@/floor/kit/iso";
import { $$, fade, nums, setAttr } from "../dom";
import { createShimmer, dot, fxLayer, hasFault, type Particle, pool } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { spinPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface PumpDriver extends MachineDriver {
  flowPu(assetId: string): number;
}

export function createPumpDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): PumpDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const fx = (id: string) => {
    const layer = fxLayer(svg, id);
    return {
      bubbles: pool(layer, 10, "circle", "sf-bubble") as readonly Particle[],
      heat: createShimmer(layer),
    };
  };
  const pumps = $$(svg, '[data-spin="pump"]').map((el) => {
    const id = assetOf(el);
    const [s0 = 0, s1 = 0] = nums(el.dataset.span);
    return {
      el,
      id,
      at: vec3(el.dataset.shaft),
      eye: vec3(el.dataset.vapour),
      r: Number(el.dataset.radius) || 0,
      s0,
      s1,
      rpm: 0,
      spin: 0,
      bearing: vec3(el.dataset.bearing),
      ...fx(id),
    };
  });
  const byId = new Map(pumps.map((p) => [p.id, p]));
  const flowPu = (id: string): number => {
    if (!num(id, "running")) return 0;
    const rated = feed.param(id, "rated_flow", 0);
    return rated > 0 ? clamp01(num(id, "flow_rate") / rated) : 0;
  };

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const p of pumps) {
        p.rpm = num(p.id, "running") ? ease(p.rpm, num(p.id, "speed_feedback"), dt, 0.8, still) : 0;
        if (!still) p.spin += (p.rpm / feed.param(p.id, "rated_rpm", 1500)) * 1.6 * PI2 * dt;
        setAttr(p.el, "d", spinPath(P, "x", p.at, p.r, p.s0, p.s1, p.spin, 8));
        if (!enabled) continue;
        const cav = hasFault(feed, p.id, "cavitation");
        for (const b of p.bubbles) {
          if (!cav || still) {
            fade(b.el, "0");
            continue;
          }
          const ph = (t * 1.6 + b.seed) % 1;
          const [ex, ey, ez] = p.eye;
          const [x, y] = iso(
            [ex + ph * 6, ey + Math.sin(b.seed * 40) * 3, ez + Math.cos(b.seed * 30) * 3],
            P,
          );
          dot(b.el, x, y);
          b.el.setAttribute("r", (0.35 + Math.sin(Math.PI * ph) * 0.6).toFixed(2));
          fade(b.el, (ph < 0.85 ? 0.8 : 0).toFixed(2));
        }
        p.heat.draw(
          hasFault(feed, p.id, "bearing_wear", "bearing_seizure") && !still,
          t,
          P,
          p.bearing,
        );
        shake(
          p.id,
          still
            ? 0
            : hasFault(feed, p.id, "bearing_seizure")
              ? 0.7
              : hasFault(feed, p.id, "cavitation", "impeller_imbalance", "bearing_wear")
                ? 0.35
                : 0,
          t,
        );
      }
    },
    flowPu,
    bar(id) {
      return byId.has(id) ? flowPu(id) : undefined;
    },
  };
}
