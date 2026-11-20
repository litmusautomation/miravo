import { iso } from "@/floor/kit/iso";
import { $$, fade, nums, setAttr } from "../dom";
import { createShimmer, dot, fxLayer, hasFault, type Particle, pool } from "../fx-kit";
import { clamp01, ease } from "../math";
import { spinPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface BoilerDriver extends MachineDriver {
  needle(name: string): number | undefined;
  firingPu(assetId: string): number;
  circulating(assetId: string): boolean;
}

const FUEL_PER_KW = 0.105;
const CIRC_SPIN = 7;

export function createBoilerDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): BoilerDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const units = $$(svg, "[data-flame]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    const circ = $$(svg, `[data-asset="${id}"] [data-spin="circ"]`)[0];
    const [c0 = 0, c1 = 0] = nums(circ?.dataset.span);
    return {
      el,
      id,
      plume: vec3(el.dataset.plume),
      dialFull: Number(el.dataset.dialFull) || 6,
      circ,
      circAt: vec3(circ?.dataset.shaft),
      circR: Number(circ?.dataset.radius) || 0,
      c0,
      c1,
      fire: 0,
      rate: 0,
      spin: 0,
      puffs: pool(layer, 9, "circle", "sf-steam bl-vapour") as readonly Particle[],
      heat: createShimmer(layer, 3, 3),
    };
  });
  const byId = new Map(units.map((u) => [u.id, u]));
  const firing = (id: string): number =>
    num(id, "running") > 0 ? clamp01(num(id, "firing_rate") / 100) : 0;

  return {
    draw(dt, t, enabled) {
      const calm = scene.reducedMotion();
      for (const u of units) {
        u.fire = ease(u.fire, firing(u.id), dt, 1.2, calm);
        const unstable = enabled && hasFault(feed, u.id, "flame_instability");
        const flicker = calm
          ? 1
          : unstable
            ? Math.max(0, 0.55 + 0.45 * Math.sin(t * 23) * Math.sin(t * 7.3)) *
              (Math.sin(t * 1.7) > 0.8 ? 0.1 : 1)
            : 0.92 + 0.08 * Math.sin(t * 17 + u.id.length);
        u.el.style.opacity = (u.fire > 0.01 ? (0.35 + 0.65 * u.fire) * flicker : 0).toFixed(2);

        const fuel = clamp01(
          num(u.id, "fuel_flow") / (feed.param(u.id, "rated_output_kw", 500) * FUEL_PER_KW),
        );
        const [px, py, pz] = u.plume;
        for (const p of u.puffs) {
          const ph = (t * (0.18 + 0.12 * fuel) + p.seed) % 1;
          if (!enabled || calm || fuel < 0.02 || p.seed > 0.25 + fuel) {
            fade(p.el, "0");
            continue;
          }
          const [x, y] = iso(
            [px + ph * 9 + Math.sin(t + p.seed * 9) * 1.5, py - ph * 3, pz + 2 + ph * 26],
            P,
          );
          dot(p.el, x, y);
          p.el.setAttribute("r", ((2 + ph * 7) * P.scale * 0.5).toFixed(2));
          fade(p.el, (Math.sin(Math.PI * ph) * (0.18 + 0.22 * fuel)).toFixed(2));
        }
        u.heat.draw(
          enabled && !calm && hasFault(feed, u.id, "scale_buildup") && u.fire > 0.05,
          t,
          P,
          [px - 3, py, pz],
        );

        u.rate = ease(
          u.rate,
          num(u.id, "circulation_pump_running") > 0 ? CIRC_SPIN : 0,
          dt,
          0.8,
          calm,
        );
        if (!calm) u.spin += u.rate * dt;
        if (u.circ)
          setAttr(u.circ, "d", spinPath(P, "x", u.circAt, u.circR, u.c0, u.c1, u.spin, 6));
        shake(u.id, enabled && !calm && unstable ? 0.25 : 0, t);
      }
    },
    bar(id) {
      return byId.has(id) ? firing(id) : undefined;
    },
    needle(name) {
      const u = byId.get(name);
      return u ? num(u.id, "system_pressure") / u.dialFull : undefined;
    },
    firingPu: firing,
    circulating: (id) => num(id, "circulation_pump_running") > 0,
  };
}
