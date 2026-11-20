import { iso } from "@/floor/kit/iso";
import { $$, fade, make, nums, setAttr } from "../dom";
import { createHiss, dot, fxLayer, hasFault, type Particle, pool } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { discPath, paddleBlades } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";

interface GensetDriver extends MachineDriver {
  fuelPu(assetId: string): number;
}

const FAN_TURNS = 1.6;
const POWER_FACTOR = 0.8;

export function createGensetDriver(
  scene: DriverScene,
  shake: (assetId: string, amp: number, t: number) => void,
): GensetDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const sets = $$(svg, "[data-rfan]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    const within = (sel: string) => $$(svg, `[data-asset="${id}"] ${sel}`);
    const fuel = within("[data-fuel]")[0];
    return {
      el,
      id,
      fan: nums(el.dataset.rfan),
      stack: vec3(el.dataset.stack),
      coolant: vec3(el.dataset.coolant),
      cap: vec3(el.dataset.cap),
      fuel,
      fuelBox: nums(fuel?.dataset.fuel),
      lamps: new Map(within("[data-glamp]").map((l) => [l.dataset.glamp ?? "", l])),
      level: 0,
      seen: false,
      rate: 0,
      turn: 0,
      leak: 0,
      puffs: pool(layer, 10, "circle", "sf-hiss") as readonly Particle[],
      steam: createHiss(layer),
      puddle: make("path", { class: "tk-puddle" }, layer),
      drips: pool(layer, 3, "ellipse", "tk-drip") as readonly Particle[],
    };
  });
  const byId = new Map(sets.map((s) => [s.id, s]));
  const loadPu = (id: string): number => {
    const rated = feed.param(id, "rated_power_kva", 0) * POWER_FACTOR;
    return rated > 0 ? clamp01(num(id, "load_actual") / rated) : 0;
  };
  const fuelPu = (id: string): number => {
    const rated = feed.param(id, "fuel_rate_full_load_lph", 0);
    return rated > 0 ? clamp01(num(id, "fuel_rate") / rated) : 0;
  };

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const s of sets) {
        const ratedHz = feed.param(s.id, "rated_frequency_hz", 50);
        s.rate = ease(
          s.rate,
          clamp01(num(s.id, "frequency") / ratedHz) * FAN_TURNS,
          dt,
          0.8,
          still,
        );
        if (!still) s.turn += s.rate * PI2 * dt;
        const blades = paddleBlades(P, s.fan, s.turn, "x");
        setAttr(s.el, "d", blades);

        const target = clamp01(num(s.id, "fuel_level_percent") / 100);
        s.level = s.seen ? ease(s.level, target, dt, 0.8, still) : target;
        s.seen = s.seen || Number.isFinite(target);
        const [x0 = 0, x1 = 0, z0 = 0, z1 = 0] = s.fuelBox;
        setAttr(s.fuel, "d", `M${x0} ${-(z0 + (z1 - z0) * s.level)}H${x1}V${-z0}H${x0}Z`);
        if (!enabled) continue;

        const running = num(s.id, "running") > 0;
        const load = loadPu(s.id);
        const black = hasFault(feed, s.id, "fuel_filter_clogged");
        const [sx, sy, sz] = s.stack;
        for (const p of s.puffs) {
          if (!running || still) {
            fade(p.el, "0");
            continue;
          }
          const ph = (t * (0.22 + 0.18 * load) + p.seed) % 1;
          const [x, y] = iso(
            [sx + ph * 18 + Math.sin(t * 1.3 + p.seed * 12) * 1.4, sy - ph * 5, sz + 2 + ph * 40],
            P,
          );
          dot(p.el, x, y);
          p.el.setAttribute("r", ((1.2 + ph * 6) * P.scale * 0.5).toFixed(2));
          p.el.classList.toggle("sf-smoke", black);
          fade(p.el, (Math.sin(Math.PI * ph) * (black ? 0.55 : 0.06 + 0.2 * load)).toFixed(2));
        }

        const leaking = hasFault(feed, s.id, "coolant_leak");
        s.leak = leaking ? Math.min(s.leak + dt, 90) : Math.max(0, s.leak - dt * 0.5);
        s.steam.draw(leaking && running && !still, t, P, s.cap, [0.4, 0.2]);
        const [lx, ly, lz] = s.coolant;
        const pr = s.leak > 0 ? 2 + 4 * (1 - Math.exp(-s.leak / 12)) : 0;
        setAttr(s.puddle, "d", pr ? discPath([lx + 3, ly + 5], pr, 0.6, P, 32) : "");
        for (const d of s.drips) {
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

        const blink = Math.floor(t * 2) % 2 === 0;
        const lamp = (name: string, on: boolean): void =>
          setAttr(s.lamps.get(name), "data-s", on && blink ? "a" : null);
        lamp("bat", hasFault(feed, s.id, "starter_battery_weak"));
        lamp("tc", hasFault(feed, s.id, "exhaust_thermocouple_failure"));
        shake(s.id, !still && hasFault(feed, s.id, "governor_fault") ? 0.35 : 0, t);
      }
    },
    bar(id) {
      return byId.has(id) ? loadPu(id) : undefined;
    },
    fuelPu,
  };
}
