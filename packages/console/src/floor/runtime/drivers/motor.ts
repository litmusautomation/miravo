import { iso } from "@/floor/kit/iso";
import { $$, nums, setAttr } from "../dom";
import { createHiss, createShimmer, fxLayer, hasFault } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { spinPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

export function createMotorDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): MachineDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const rated = (id: string): number => feed.param(id, "rated_rpm", 1500);
  const motors = $$(svg, '[data-spin="motor"]').map((el) => {
    const id = assetOf(el);
    const [s0 = 0, s1 = 0] = nums(el.dataset.span);
    const group = el.closest("[data-asset]");
    const layer = fxLayer(svg, id);
    const found = (sel: string): SVGElement | null => group?.querySelector<SVGElement>(sel) ?? null;
    const swirl = found("[data-swirl]");
    return {
      el,
      id,
      at: vec3(el.dataset.shaft),
      r: Number(el.dataset.radius) || 0,
      s0,
      s1,
      bearing: vec3(el.dataset.bearing),
      swirl,
      swirlAt: nums(swirl?.dataset.swirl),
      rpm: 0,
      spin: 0,
      heat: createShimmer(layer),
      smoke: createHiss(layer, "smoke"),
    };
  });
  const byId = new Map(motors.map((m) => [m.id, m]));

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const m of motors) {
        m.rpm = ease(m.rpm, num(m.id, "speed_feedback"), dt, 0.8, still);
        if (!still) m.spin += (m.rpm / rated(m.id)) * 1.6 * PI2 * dt;
        setAttr(m.el, "d", spinPath(P, "z", m.at, m.r, m.s0, m.s1, m.spin, 8));
        if (m.swirl) {
          const [cx = 0, cy = 0, z = 0, rad = 0] = m.swirlAt;
          const k = clamp01(m.rpm / rated(m.id));
          let d = "";
          for (let a = 0; a < 3; a++) {
            const rr = rad * (0.38 + a * 0.24);
            const start = m.spin * 0.35 + (a * PI2) / 3;
            const pts = Array.from({ length: 9 }, (_, i) => {
              const ang = start + (i / 8) * 1.5;
              return iso([cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, z], P);
            });
            d += `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}`;
          }
          setAttr(m.swirl, "d", m.rpm > 20 ? d : "");
          m.swirl.style.opacity = (0.25 + k * 0.55).toFixed(2);
        }
        if (!enabled) continue;
        const hot = hasFault(feed, m.id, "bearing_defect_inner_race", "winding_insulation");
        m.heat.draw((hot || hasFault(feed, m.id, "winding_burnout")) && !still, t, P, m.bearing);
        m.smoke.draw(
          hasFault(feed, m.id, "winding_burnout") && !still,
          t,
          P,
          m.bearing,
          [0.2, 0.5],
        );
        shake(
          m.id,
          still
            ? 0
            : hasFault(feed, m.id, "rotor_imbalance")
              ? 0.5
              : hasFault(feed, m.id, "bearing_defect_inner_race")
                ? 0.35
                : 0,
          t,
        );
      }
    },
    bar(id) {
      const m = byId.get(id);
      return m ? clamp01(num(id, "speed_feedback") / (rated(id) * 1.3)) : undefined;
    },
  };
}
