import { lineOnTop } from "@/floor/kit/iso";
import { $$, nums, setAttr } from "../dom";
import { createShimmer, fxLayer, hasFault } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface SubstationDriver extends MachineDriver {
  flowPu(assetId: string): number;
}

/** Primary flow (m3/h) at design load per kW: 30 K across the exchanger. */
const FLOW_PER_KW = 3600 / (4186 * 30 * 0.97);
const SPIN = 8;
const scatter = (w: SVGElement): number => (Number(w.dataset.win) * 37) % 101;

export function createSubstationDriver(scene: DriverScene): SubstationDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const units = $$(svg, "[data-valve]").map((el) => {
    const id = assetOf(el);
    const within = (sel: string) => $$(svg, `[data-asset="${id}"] ${sel}`);
    const rotor = within('[data-spin="sub"]')[0];
    return {
      id,
      el,
      at: nums(el.dataset.valve),
      rotor,
      rotorAt: vec3(rotor?.dataset.at),
      rotorR: Number(rotor?.dataset.radius) || 2,
      foul: within("[data-foul]")[0],
      act: within("[data-act]")[0],
      wins: within("[data-win]").sort((a, b) => scatter(a) - scatter(b)),
      valve: 0,
      rate: 0,
      spin: 0,
      lit: -1,
      heat: createShimmer(fxLayer(svg, id), 3, 2),
      ret: vec3(el.dataset.ret),
    };
  });
  const byId = new Map(units.map((u) => [u.id, u]));

  return {
    draw(dt, t, enabled) {
      const calm = scene.reducedMotion();
      for (const u of units) {
        u.valve = ease(u.valve, clamp01(num(u.id, "control_valve_position") / 100), dt, 0.6, calm);
        const [x = 0, y = 0, z = 0, len = 4] = u.at;
        setAttr(
          u.el,
          "d",
          lineOnTop([x, y], [x, y], z, P) +
            lineOnTop([x - 1.6, y], [x + 1.6, y], z + u.valve * len, P),
        );
        u.rate = ease(u.rate, (num(u.id, "circulation_pump_speed") / 100) * SPIN, dt, 0.8, calm);
        if (!calm) u.spin += u.rate * dt;
        if (u.rotor) {
          const [rx, ry, rz] = u.rotorAt;
          let d = "";
          for (let i = 0; i < 3; i++) {
            const a = u.spin + (i * PI2) / 3;
            d += lineOnTop(
              [rx, ry],
              [rx + Math.cos(a) * u.rotorR, ry + Math.sin(a) * u.rotorR],
              rz,
              P,
            );
          }
          setAttr(u.rotor, "d", d);
        }
        if (u.foul)
          u.foul.style.opacity = enabled && hasFault(feed, u.id, "hx_fouling") ? "0.85" : "0";
        const stuck = enabled && hasFault(feed, u.id, "valve_stuck");
        setAttr(u.act, "data-s", stuck ? (Math.sin(t * 6) > 0 ? "a" : null) : null);
        u.heat.draw(enabled && !calm && hasFault(feed, u.id, "low_delta_t"), t, P, u.ret);
        const lit = Math.round(clamp01(num(u.id, "occupancy_pu")) * u.wins.length);
        if (lit !== u.lit) {
          u.lit = lit;
          for (const [i, w] of u.wins.entries()) setAttr(w, "data-on", i < lit ? "" : null);
        }
      }
    },
    bar(id) {
      return byId.has(id)
        ? clamp01(num(id, "heat_delivered_kw") / feed.param(id, "design_load_kw", 500))
        : undefined;
    },
    flowPu(id) {
      const design = feed.param(id, "design_load_kw", 0) * FLOW_PER_KW;
      return design > 0 ? clamp01(num(id, "primary_flow") / design) : 0;
    },
  };
}
