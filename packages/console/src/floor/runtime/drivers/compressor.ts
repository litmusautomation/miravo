import { $$, nums, setAttr } from "../dom";
import { createHiss, createShimmer, fxLayer, hasFault } from "../fx-kit";
import { clamp01, ease } from "../math";
import { spinPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface CompressorDriver extends MachineDriver {
  needle(name: string): number | undefined;
  deliveredPu(assetId: string): number;
}

const SPIN_RATE = 9;

export function createCompressorDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): CompressorDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const units = $$(svg, '[data-spin="comp"]').map((el) => {
    const [s0 = 0, s1 = 0] = nums(el.dataset.span);
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    return {
      el,
      id,
      at: vec3(el.dataset.shaft),
      relief: vec3(el.dataset.relief),
      crank: vec3(el.dataset.crank),
      r: Number(el.dataset.radius) || 0,
      s0,
      s1,
      barFull: Number(el.dataset.headerFull) || 10,
      dialFull: Number(el.dataset.dialFull) || 20,
      rate: 0,
      spin: 0,
      hiss: createHiss(layer),
      heat: createShimmer(layer),
    };
  });
  const byId = new Map(units.map((u) => [u.id, u]));

  return {
    draw(dt, t, enabled) {
      const calm = scene.reducedMotion();
      for (const u of units) {
        u.rate = ease(u.rate, num(u.id, "running") > 0 ? SPIN_RATE : 0, dt, 0.8, calm);
        if (!calm) u.spin += u.rate * dt;
        setAttr(u.el, "d", spinPath(P, "x", u.at, u.r, u.s0, u.s1, u.spin, 8));
        if (!enabled) continue;
        u.hiss.draw(hasFault(feed, u.id, "valve_leak") && !calm, t, P, u.relief, [0.3, 0.8]);
        u.heat.draw(
          hasFault(feed, u.id, "bearing_wear", "bearing_seizure", "oil_degradation") && !calm,
          t,
          P,
          u.crank,
        );
        shake(
          u.id,
          calm
            ? 0
            : hasFault(feed, u.id, "bearing_seizure")
              ? 0.6
              : hasFault(feed, u.id, "bearing_wear")
                ? 0.3
                : 0,
          t,
        );
      }
    },
    bar(id) {
      const u = byId.get(id);
      return u ? clamp01(num(id, "header_pressure") / u.barFull) : undefined;
    },
    needle(name) {
      const u = byId.get(name);
      return u ? num(u.id, "header_pressure") / u.dialFull : undefined;
    },
    deliveredPu(id) {
      const rated = feed.param(id, "rated_cfm", 0);
      return rated > 0 ? clamp01(num(id, "discharge_flow") / rated) : 0;
    },
  };
}
