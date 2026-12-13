/**
 * The blending machines: the dispensing booth (downflow, plenum fan, operator, powder haze), the
 * kettle (seal drips) and the vacuum planetary mixer (vacuum hiss, gearbox and
 * disperser wear). Their drive couplings, sight tubes and rolls are `parts.ts`.
 */
import { iso } from "@/floor/kit/iso";
import { $, $$, fade, nums, setAttr } from "../dom";
import { createDrips } from "../fx-drips";
import { createHiss, createShimmer, dot, fxLayer, hasFault, pool } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { fanPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface BlendingDriver extends MachineDriver {
  needle(name: string): number | undefined;
}

type Shake = (assetId: string, amp: number, t: number) => void;

export function createBlendingDriver(scene: DriverScene, shake: Shake): BlendingDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, m: string): number => feed.num(id, m);
  const booths = $$(svg, "[data-downflow]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    const fan = $(svg, `[data-asset="${id}"] [data-boothfan]`);
    return {
      el,
      id,
      box: nums(el.dataset.downflow),
      fan,
      fanAt: nums(fan?.dataset.boothfan),
      operator: $(svg, `[data-asset="${id}"] [data-operator]`),
      haze: vec3($(svg, `[data-asset="${id}"] [data-haze]`)?.dataset.haze),
      dust: pool(layer, 10, "circle", "pf-dust"),
      flow: 0,
      phase: 0,
      spin: 0,
    };
  });
  const vessels = $$(svg, "[data-seal]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    const kettle = $(svg, `[data-asset="${id}"] [data-drive="agitator_speed"]`) !== null;
    return {
      id,
      model: kettle ? "kettle" : "mixer",
      seal: vec3(el.dataset.seal),
      jacket: vec3($(svg, `[data-asset="${id}"] [data-jacket]`)?.dataset.jacket),
      drips: kettle ? createDrips(layer) : null,
      heat: kettle ? null : createShimmer(layer, 3, 3),
      hiss: kettle ? null : createHiss(layer),
    };
  });
  const boothIds = new Set(booths.map((b) => b.id));
  const kind = new Map(vessels.map((v) => [v.id, v.model]));

  const arrows = (box: readonly number[], phase: number): string => {
    const [x0 = 0, x1 = 0, y0 = 0, y1 = 0, top = 0, bottom = 0] = box;
    let d = "";
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 2; j++) {
        const x = x0 + ((x1 - x0) * (i + 0.5)) / 3;
        const y = y0 + ((y1 - y0) * (j + 0.5)) / 2;
        const z = top - ((phase + (i * 0.37 + j * 0.5)) % 1) * (top - bottom);
        const [ax, ay] = iso([x - 1.6, y, z + 1.6], P);
        const [bx, by] = iso([x, y, z], P);
        const [cx, cy] = iso([x + 1.6, y, z + 1.6], P);
        d += `M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}L${cx.toFixed(1)} ${cy.toFixed(1)}`;
      }
    return d;
  };

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const b of booths) {
        const design = feed.param(b.id, "design_velocity_mps", 0.45) || 0.45;
        const v = num(b.id, "running") > 0 ? clamp01(num(b.id, "downflow_velocity") / design) : 0;
        b.flow = ease(b.flow, v, dt, 0.8, still);
        if (!still) {
          b.phase = (b.phase + b.flow * 0.5 * dt) % 1;
          b.spin += b.flow * 1.6 * PI2 * dt;
        }
        setAttr(b.el, "d", b.flow > 0.05 ? arrows(b.box, b.phase) : "");
        setAttr(b.fan, "d", fanPath(P, b.fanAt, b.spin));
        setAttr(b.operator, "style", num(b.id, "occupied") > 0 ? null : "display:none");
        const powder = enabled && hasFault(feed, b.id, "powder_exposure_excursion") && !still;
        const density = clamp01(num(b.id, "powder_exposure"));
        b.dust.forEach((p, i) => {
          if (!powder) {
            fade(p.el, "0");
            return;
          }
          const ph = (t * 0.12 + p.seed) % 1;
          const [x, y] = iso(
            [
              b.haze[0] + Math.sin(t * 0.7 + i * 2.1) * 14,
              b.haze[1] + Math.cos(t * 0.5 + i) * 10,
              b.haze[2] + ph * 14,
            ],
            P,
          );
          dot(p.el, x, y);
          p.el.setAttribute("r", (P.scale * (0.8 + ph)).toFixed(2));
          fade(p.el, (Math.sin(Math.PI * ph) * (0.25 + 0.5 * density)).toFixed(2));
        });
        shake(b.id, enabled && hasFault(feed, b.id, "fan_failure") && !still ? 0.2 : 0, t);
      }
      for (const v of vessels) {
        const on = (...f: string[]) => enabled && !still && hasFault(feed, v.id, ...f);
        if (v.model === "kettle") {
          v.drips?.draw(on("agitator_seal_wear"), dt, t, P, v.seal);
          shake(v.id, on("agitator_failure") ? 0.25 : 0, t);
        } else {
          v.hiss?.draw(on("vacuum_leak"), t, P, v.seal, [0.6, 0.6]);
          v.heat?.draw(on("disperser_bearing"), t, P, v.jacket);
          shake(
            v.id,
            on("gearbox_wear", "gearbox_failure") ? 0.3 : on("disperser_bearing") ? 0.15 : 0,
            t,
          );
        }
      }
    },
    bar(id) {
      if (boothIds.has(id))
        return clamp01(
          num(id, "scale_net_weight") / (feed.param(id, "target_weight_kg", 25) || 25),
        );
      const k = kind.get(id);
      if (k === "kettle") return clamp01(num(id, "level_percent") / 100);
      if (k === "mixer") return clamp01(num(id, "batch_fraction"));
      return undefined;
    },
    needle(name) {
      const [id = "", dial] = name.split(":");
      if (dial === "dp" && boothIds.has(id))
        return (
          num(id, "hepa_filter_dp") / (2 * (feed.param(id, "design_filter_dp_pa", 250) || 250))
        );
      if (dial === "t" && kind.get(id) === "kettle") return num(id, "product_temperature") / 100;
      if (dial === "vac" && kind.get(id) === "mixer") return 1 - num(id, "vacuum_pressure");
      return undefined;
    },
  };
}
