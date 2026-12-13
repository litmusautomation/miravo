/**
 * Site instruments and small utility skids: the power meters' kWh LEDs blink in proportion to the
 * load, the gas meter's index wheel turns with the gas flow, the weather mast's cups spin with the
 * wind and its vane points into it, the purified water skid's UV lamp glows with its intensity and
 * its membranes tint when they foul, and the air receiver drains condensate on its gauge.
 */
import { iso, lineOnTop } from "@/floor/kit/iso";
import { $, $$, fade, nums, setAttr } from "../dom";
import { createHiss, dot, fxLayer, hasFault, pool } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface SiteDriver extends MachineDriver {
  needle(name: string): number | undefined;
}

type Shake = (assetId: string, amp: number, t: number) => void;

/** One LED blink per this many kWh, scaled so a 40 kW feeder blinks about once a second. */
const KW_PER_BLINK_HZ = 40;

export function createSiteDriver(scene: DriverScene, shake: Shake): SiteDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, m: string): number => feed.num(id, m);
  const leds = $$(svg, "[data-ledpulse]").map((el) => ({ el, id: assetOf(el), phase: 0 }));
  const gas = $$(svg, "[data-index]").map((el) => ({
    el,
    id: assetOf(el),
    at: nums(el.dataset.index),
    turn: 0,
  }));
  const masts = $$(svg, "[data-cups]").map((el) => {
    const id = assetOf(el);
    const vane = $(svg, `[data-asset="${id}"] [data-vane]`);
    return {
      el,
      id,
      cups: nums(el.dataset.cups),
      vane,
      vaneAt: nums(vane?.dataset.vane),
      rain: vec3($(svg, `[data-asset="${id}"] [data-rain]`)?.dataset.rain),
      drops: pool(fxLayer(svg, id), 5, "ellipse", "pf-rain"),
      spin: 0,
      dir: 0,
    };
  });
  const skids = $$(svg, "[data-uv]").map((el) => {
    const id = assetOf(el);
    return { el, id, ro: $$(svg, `[data-asset="${id}"] [data-ro]`) };
  });
  const receivers = $$(svg, "[data-condensate]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    return {
      id,
      at: vec3(el.dataset.condensate),
      leakAt: vec3($(svg, `[data-asset="${id}"] [data-airleak]`)?.dataset.airleak),
      hiss: createHiss(layer),
      leak: createHiss(layer),
    };
  });
  const emsIds = new Set($$(svg, "[data-ems]").map(assetOf));

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const l of leds) {
        if (!still) l.phase = (l.phase + (num(l.id, "power_kw") / KW_PER_BLINK_HZ) * dt) % 1;
        setAttr(l.el, "data-on", l.phase < 0.12 && num(l.id, "power_kw") > 0.1 ? "" : null);
      }
      for (const g of gas) {
        if (!still) g.turn += clamp01(num(g.id, "flow_m3h") / 6) * 1.6 * PI2 * dt;
        const [x = 0, y = 0, z = 0, r = 0] = g.at;
        const [cx, cy] = iso([x, y, z], P);
        const [ex, ey] = iso([x + Math.cos(g.turn) * r, y, z + Math.sin(g.turn) * r], P);
        setAttr(g.el, "d", `M${cx.toFixed(1)} ${cy.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}`);
      }
      for (const m of masts) {
        if (!still) m.spin += clamp01(num(m.id, "wind_speed_ms") / 12) * 1.6 * PI2 * dt;
        const [x = 0, y = 0, z = 0, r = 0] = m.cups;
        let d = "";
        for (let i = 0; i < 3; i++) {
          const a = m.spin + (i * PI2) / 3;
          d += lineOnTop([x, y], [x + Math.cos(a) * r, y + Math.sin(a) * r], z, P);
        }
        setAttr(m.el, "d", d);
        m.dir = ease(m.dir, (num(m.id, "wind_direction_deg") * Math.PI) / 180, dt, 2, still);
        const [vx = 0, vy = 0, vz = 0, vl = 0] = m.vaneAt;
        setAttr(
          m.vane,
          "d",
          lineOnTop(
            [vx - Math.sin(m.dir) * vl * 0.4, vy + Math.cos(m.dir) * vl * 0.4],
            [vx + Math.sin(m.dir) * vl, vy - Math.cos(m.dir) * vl],
            vz,
            P,
          ),
        );
        const raining = num(m.id, "rain_active") > 0 && !still;
        m.drops.forEach((p) => {
          if (!raining) {
            fade(p.el, "0");
            return;
          }
          const ph = (t * 1.4 + p.seed) % 1;
          const [px, py] = iso(
            [m.rain[0] + (p.seed - 0.5) * 4, m.rain[1], m.rain[2] + 14 - ph * 14],
            P,
          );
          dot(p.el, px, py);
          p.el.setAttribute("rx", "0.3");
          p.el.setAttribute("ry", "0.9");
          fade(p.el, "0.6");
        });
      }
      for (const s of skids) {
        setAttr(
          s.el,
          "style",
          `opacity:${(0.15 + 0.85 * clamp01(num(s.id, "uv_intensity_pct") / 100)).toFixed(2)}`,
        );
        const fouled = enabled && hasFault(feed, s.id, "ro_membrane_fouling");
        for (const r of s.ro) setAttr(r, "data-s", fouled ? "foul" : null);
        shake(
          s.id,
          enabled && !still && hasFault(feed, s.id, "loop_pump_bearing_fault") ? 0.25 : 0,
          t,
        );
      }
      for (const r of receivers) {
        const leakCfm = feed.param(r.id, "leak_cfm", 6);
        r.hiss.draw(enabled && !still && num(r.id, "drain_flow") > 2, t, P, r.at, [0.5, 0.5]);
        r.leak.draw(
          enabled && !still && num(r.id, "leak_flow") > leakCfm * 2,
          t,
          P,
          r.leakAt,
          [0, -1],
        );
      }
    },
    bar(id) {
      if (leds.some((l) => l.id === id)) return clamp01(num(id, "power_kw") / 250);
      if (masts.some((m) => m.id === id)) return clamp01(num(id, "wind_speed_ms") / 20);
      if (skids.some((s) => s.id === id))
        return clamp01(
          num(id, "loop_flow_m3h") / (feed.param(id, "loop_design_flow_m3h", 12) * 1.3),
        );
      if (receivers.some((r) => r.id === id)) return clamp01(num(id, "header_pressure") / 10);
      if (emsIds.has(id)) return clamp01(num(id, "particle_utilization"));
      return undefined;
    },
    needle(name) {
      const [id = "", dial] = name.split(":");
      if (dial === "p" && receivers.some((r) => r.id === id))
        return num(id, "receiver_pressure") / 12;
      if (dial === "dew" && receivers.some((r) => r.id === id))
        return num(id, "dew_point_degc") / 25;
      if (dial === "p" && gas.some((g) => g.id === id)) return num(id, "gas_pressure_mbar") / 50;
      if (dial === "dp" && emsIds.has(id))
        return (
          num(id, "differential_pressure") /
          (2 * (feed.param(id, "pressure_setpoint_pa", 20) || 20))
        );
      return undefined;
    },
  };
}
