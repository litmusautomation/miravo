import { $$, nums, setAttr } from "../dom";
import { createHiss, fxLayer, hasFault } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { fanPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface ChillerDriver extends MachineDriver {
  needle(name: string): number | undefined;
}

const SUCTION_FULL = 10;
const DISCHARGE_FULL = 25;

export function createChillerDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): ChillerDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const units = $$(svg, "[data-chiller]").map((el) => {
    const id = assetOf(el);
    const within = (sel: string) => $$(svg, `[data-asset="${id}"] ${sel}`);
    return {
      id,
      leak: vec3(el.dataset.chiller),
      fans: within("[data-fan]").map((fan) => ({ el: fan, at: nums(fan.dataset.fan) })),
      foul: within("[data-foul]"),
      hiss: createHiss(fxLayer(svg, id), "frost"),
      rate: 0,
      fan: 0,
    };
  });
  const byId = new Map(units.map((u) => [u.id, u]));

  return {
    draw(dt, t, enabled) {
      const calm = scene.reducedMotion();
      for (const u of units) {
        u.rate = ease(u.rate, num(u.id, "condenser_fan_tag"), dt, 1.2, calm);
        if (!calm) u.fan += u.rate * 1.4 * PI2 * dt;
        for (const { el, at } of u.fans) setAttr(el, "d", fanPath(P, at, u.fan));
        const on = (fault: string) => enabled && hasFault(feed, u.id, fault);
        u.hiss.draw(on("refrigerant_leak") && !calm, t, P, u.leak, [0.2, 1]);
        const dirty = on("dirty_condenser") ? "1" : "0";
        for (const g of u.foul) g.style.opacity = dirty;
        shake(
          u.id,
          calm ? 0 : on("compressor_seizure") ? 0.5 : on("compressor_failure") ? 0.25 : 0,
          t,
        );
      }
    },
    bar(id) {
      return byId.has(id) ? clamp01(num(id, "cooling_load_pu")) : undefined;
    },
    needle(name) {
      const [id = "", dial] = name.split(":");
      if (!byId.has(id)) return undefined;
      return dial === "suction"
        ? num(id, "refrigerant_pressure_suction") / SUCTION_FULL
        : num(id, "refrigerant_pressure_discharge") / DISCHARGE_FULL;
    },
  };
}
