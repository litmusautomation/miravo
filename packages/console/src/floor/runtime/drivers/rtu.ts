import { $$, nums, setAttr } from "../dom";
import { createHiss, fxLayer, hasFault } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { fanPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface RtuDriver extends MachineDriver {
  airPu(assetId: string): number;
}

export function createRtuDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): RtuDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const units = $$(svg, "[data-rtu]").map((el) => {
    const id = assetOf(el);
    const within = (sel: string) => $$(svg, `[data-asset="${id}"] ${sel}`);
    return {
      id,
      leak: vec3(el.dataset.rtu),
      fans: within("[data-fan]").map((fan) => ({ el: fan, at: nums(fan.dataset.fan) })),
      foul: within("[data-foul]"),
      hiss: createHiss(fxLayer(svg, id), "frost"),
      rate: 0,
      spin: 0,
    };
  });
  const byId = new Map(units.map((u) => [u.id, u]));
  const air = (id: string): number =>
    clamp01(num(id, "supply_airflow_cfm") / feed.param(id, "rated_airflow_cfm", 12000));

  return {
    draw(dt, t, enabled) {
      const calm = scene.reducedMotion();
      for (const u of units) {
        const want =
          num(u.id, "compressor_stage2_active") > 0
            ? 1.4
            : num(u.id, "compressor_stage1_active") > 0
              ? 0.9
              : 0;
        u.rate = ease(u.rate, want, dt, 1.2, calm);
        if (!calm) u.spin += u.rate * PI2 * dt;
        for (const { el, at } of u.fans) setAttr(el, "d", fanPath(P, at, u.spin));
        const on = (fault: string) => enabled && hasFault(feed, u.id, fault);
        u.hiss.draw(on("refrigerant_leak") && !calm, t, P, u.leak, [0.3, 1]);
        const dirty = on("dirty_filter") ? "0.85" : "0";
        for (const g of u.foul) g.style.opacity = dirty;
        shake(u.id, calm ? 0 : on("compressor_failure") ? 0.3 : 0, t);
      }
    },
    bar(id) {
      return byId.has(id) ? air(id) : undefined;
    },
    airPu: air,
  };
}
