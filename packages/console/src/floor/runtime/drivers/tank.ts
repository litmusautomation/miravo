import { circleRing, iso } from "@/floor/kit/iso";
import { $, $$, fade, make, nums, setAttr } from "../dom";
import { dot, fxLayer, hasFault, type Particle, pool } from "../fx-kit";
import { clamp01, ease } from "../math";
import { discPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface TankDriver extends MachineDriver {
  level(assetId: string): number | undefined;
}

const SURFACE_STEPS = 72;

export function createTankDriver(scene: DriverScene): TankDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const ids = new Set<string>();
  for (const el of $$(svg, "[data-level], [data-surface]")) ids.add(assetOf(el));
  const tanks = [...ids].map((id) => {
    const within = (sel: string) => $(svg, `[data-asset="${id}"] ${sel}`);
    const layer = fxLayer(svg, id);
    const leakAt = vec3(within("[data-leak]")?.dataset.leak);
    const inletEl = within("[data-inlet]");
    const surfaceEl = within("[data-surface]");
    return {
      id,
      level: 0,
      seen: false,
      window: within("[data-level]"),
      box: nums(within("[data-level]")?.dataset.level),
      surface: surfaceEl,
      range: nums(surfaceEl?.dataset.surface),
      inlet: inletEl,
      inletAt: vec3(inletEl?.dataset.inlet),
      sheet: within("[data-sheet]"),
      lamps: new Map(
        $$(svg, `[data-asset="${id}"] [data-lamp]`).map((l) => [l.dataset.lamp ?? "", l]),
      ),
      leakAt,
      puddle: make("path", { class: "tk-puddle" }, layer),
      drips: pool(layer, 3, "ellipse", "tk-drip") as readonly Particle[],
      ripples: (inletEl
        ? pool(within("[data-ripples]") ?? layer, 2, "path", "tk-ripple")
        : []) as readonly Particle[],
      age: 0,
    };
  });
  const byId = new Map(tanks.map((tk) => [tk.id, tk]));

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const tk of tanks) {
        const target = clamp01(num(tk.id, "level_percent") / 100);
        tk.level = tk.seen ? ease(tk.level, target, dt, 0.8, still) : target;
        tk.seen = tk.seen || Number.isFinite(target);

        if (tk.window) {
          const [x0 = 0, x1 = 0, z0 = 0, z1 = 0] = tk.box;
          const top = z0 + (z1 - z0) * tk.level;
          setAttr(tk.window, "d", `M${x0} ${-top}H${x1}V${-z0}H${x0}Z`);
        }
        let surfaceZ = 0;
        if (tk.surface) {
          const [cx = 0, cy = 0, rad = 0, zEmpty = 0, zFull = 0] = tk.range;
          surfaceZ = zEmpty + (zFull - zEmpty) * tk.level;
          const pts = circleRing(cx, cy, rad, SURFACE_STEPS).map(([x, y]) =>
            iso([x, y, surfaceZ], P),
          );
          setAttr(
            tk.surface,
            "d",
            `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`,
          );
        }
        if (!enabled) continue;

        const inflow = num(tk.id, "inflow_rate") > 0.02;
        if (tk.inlet) {
          const [sx, sy, sz] = tk.inletAt;
          const [x0, y0] = iso([sx, sy, sz - 0.6], P);
          const [x1, y1] = iso([sx, sy, surfaceZ], P);
          const [ux] = iso([sx + 1, sy, sz], P);
          const unit = Math.abs(ux - x0);
          const top = 1.7 * unit;
          const foot = 1.1 * unit;
          const f = (n: number) => n.toFixed(1);
          setAttr(
            tk.inlet,
            "d",
            inflow
              ? `M${f(x0 - top)} ${f(y0)}L${f(x0 + top)} ${f(y0)}L${f(x1 + foot)} ${f(y1)}L${f(x1 - foot)} ${f(y1)}Z`
              : "",
          );
          for (const [i, rp] of tk.ripples.entries()) {
            if (!inflow || still) {
              fade(rp.el, "0");
              continue;
            }
            const ph = (t * 0.7 + i / 2) % 1;
            const pts = circleRing(sx, sy, 1 + ph * 7, 28).map(([x, y]) =>
              iso([x, y, surfaceZ], P),
            );
            rp.el.setAttribute(
              "d",
              `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`,
            );
            fade(rp.el, ((1 - ph) * 0.7).toFixed(2));
          }
        }

        const blink = Math.floor(t * 2) % 2 === 0;
        const lamp = (name: string, state: string): void =>
          setAttr(tk.lamps.get(name), "data-s", state || null);
        lamp("level", hasFault(feed, tk.id, "level_sensor_drift") ? (blink ? "a" : "") : "g");
        lamp("temp", hasFault(feed, tk.id, "temperature_transmitter_failure") ? "r" : "g");
        lamp("inlet", hasFault(feed, tk.id, "inlet_valve_stuck") ? "a" : "");
        lamp("high", num(tk.id, "level_switch_high") > 0 ? "r" : "");

        const overflow = hasFault(feed, tk.id, "overflow");
        setAttr(tk.sheet, "data-on", overflow ? "" : null);
        const leaking = hasFault(feed, tk.id, "outlet_leak") || overflow;
        tk.age = leaking ? Math.min(tk.age + dt, 90) : Math.max(0, tk.age - dt * 0.5);
        const pr = tk.age > 0 ? 3 + 7 * (1 - Math.exp(-tk.age / 12)) : 0;
        const [lx, ly, lz] = tk.leakAt;
        setAttr(tk.puddle, "d", pr ? discPath([lx, ly + 3], pr, 0.6, P, 32) : "");
        for (const d of tk.drips) {
          if (!leaking || still) {
            fade(d.el, "0");
            continue;
          }
          const ph = (t * 0.9 + d.seed) % 1;
          const [x, y] = iso([lx, ly, lz - ph * ph * lz], P);
          dot(d.el, x, y);
          d.el.setAttribute("rx", "0.5");
          d.el.setAttribute("ry", (0.45 + ph * 0.5).toFixed(2));
          fade(d.el, "0.9");
        }
      }
    },
    bar(id) {
      return byId.get(id)?.level;
    },
    level(id) {
      return byId.get(id)?.level;
    },
  };
}
