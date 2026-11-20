import { $$, nums, setAttr } from "../dom";
import { createHiss, createShimmer, fxLayer, hasFault } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { paddleBlades } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

export function createFanDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): MachineDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const rated = (id: string): number => feed.param(id, "rated_rpm", 1500);
  const fans = $$(svg, "[data-vfan]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    return {
      el,
      id,
      blades: nums(el.dataset.vfan),
      axis: el.dataset.axis === "z" ? ("z" as const) : ("y" as const),
      top: vec3(el.dataset.top),
      bearing: vec3(el.dataset.bearing),
      rpm: 0,
      turn: 0,
      heat: createShimmer(layer, 3, 3),
      smoke: createHiss(layer, "smoke"),
    };
  });
  const byId = new Map(fans.map((fan) => [fan.id, fan]));

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const fan of fans) {
        fan.rpm = ease(fan.rpm, num(fan.id, "speed_feedback"), dt, 0.8, still);
        if (!still) fan.turn += (fan.rpm / rated(fan.id)) * 1.6 * PI2 * dt;
        setAttr(fan.el, "d", paddleBlades(P, fan.blades, fan.turn, fan.axis));
        if (!enabled) continue;
        const hot = hasFault(feed, fan.id, "bearing_defect_inner_race", "winding_insulation");
        const burnt = hasFault(feed, fan.id, "winding_burnout");
        fan.heat.draw((hot || burnt) && !still, t, P, fan.bearing);
        fan.smoke.draw(burnt && !still, t, P, fan.top, [0.2, 0.5]);
        shake(
          fan.id,
          still
            ? 0
            : hasFault(feed, fan.id, "rotor_imbalance")
              ? 0.5
              : hasFault(feed, fan.id, "bearing_defect_inner_race")
                ? 0.35
                : 0,
          t,
        );
      }
    },
    bar(id) {
      return byId.has(id) ? clamp01(num(id, "speed_feedback") / (rated(id) * 1.3)) : undefined;
    },
  };
}
