import { iso } from "@/floor/kit/iso";
import type { Vec3 } from "@/floor/kit/types";
import type { SmartFactoryIds } from "@/floor/layouts/smart-factory/assets";
import type { BeltState } from "./belts";
import { $, fade, make, nums, setAttr } from "./dom";
import { createHiss, createShaker, createShimmer, dot, fxLayer, hasFault, pool } from "./fx-kit";
import { RAM_FULL, RAM_TRAVEL } from "./press-cell";
import { type RobotMotion, shoulderOf } from "./robot-motion";
import type { FloorScene } from "./scene";
import { discPath } from "./shapes";

const CONVEYOR_SHAKE: readonly (readonly [fault: string, amp: number])[] = [
  ["bearing_failure", 0.3],
  ["belt_misalignment", 0.15],
  ["belt_slip", 0.1],
];

interface Faults {
  draw(dt: number, t: number, ram: number, enabled: boolean): void;
  shake(assetId: string, amp: number, t: number): void;
}

interface FaultRobot {
  readonly id: string;
  readonly motion: RobotMotion;
}

export function createFaults(
  scene: FloorScene<SmartFactoryIds>,
  robots: readonly FaultRobot[],
  belts: readonly BeltState[],
): Faults {
  const { svg, P, feed, ids } = scene;
  const K = P.scale;
  const has = (id: string, ...names: string[]): boolean => hasFault(feed, id, ...names);
  const fxOf = (id: string): SVGElement => fxLayer(svg, id);

  const shake = createShaker(svg);

  const leakLayer = fxOf(ids.press);
  const leak = {
    age: 0,
    puddle: make("path", { class: "sf-puddle" }, leakLayer),
    sheen: make("path", { class: "sf-puddle-sheen" }, leakLayer),
    drops: pool(leakLayer, 3, "ellipse", "sf-drip"),
    splash: make("path", { class: "sf-splash" }, leakLayer),
  };
  const hisses = [
    {
      at: [70, -19, 19] as const,
      dir: [0.6, 1] as const,
      on: () => has(ids.press, "air_pressure_loss"),
      hiss: createHiss(fxOf(ids.press)),
    },
    {
      at: [56, -24, 22] as const,
      dir: [0.4, -0.5] as const,
      on: () => has(ids.press, "overpressure"),
      hiss: createHiss(fxOf(ids.press)),
    },
  ];
  const hpuHeat = createShimmer(leakLayer, 3, 4);
  const driveAt = (b: BeltState): Vec3 => (b.id === "wash" ? [-98, 40, 14] : [b.x1 - 3, b.y1, b.z]);
  const drives = belts.flatMap((b) =>
    b.station
      ? [
          {
            id: b.station,
            at: driveAt(b),
            smoke: createHiss(fxOf(b.station)),
            heat: createShimmer(fxOf(b.station), 2, 3),
          },
        ]
      : [],
  );
  const cncFx = fxOf(ids.cnc);
  const sparksAt = [-266, 30, 34] as const;
  const sparkPs = pool(cncFx, 24, "path", "sf-spark");
  const heat = createShimmer(cncFx);
  const cncScreenHead = $(
    svg,
    `[data-spark="${ids.cnc}"]`,
  )?.parentElement?.querySelector<SVGElement>(".sf-hmi-head");
  const robotFx = robots.map(({ id, motion }) => ({
    id,
    motion,
    bleed: createHiss(fxOf(id)),
    heat: createShimmer(fxOf(id), 3, 3),
    hit: -1,
  }));
  const drainBox = $(svg, "[data-drain]");
  const drainAt = nums(drainBox?.dataset.drain);
  const drainPs = drainBox ? pool(drainBox, 9, "circle", "sf-hiss") : [];
  const drainLed = $(svg, "[data-drain-led]");

  return {
    shake,
    draw(dt, t, ram, enabled) {
      if (!enabled) return;
      const calm = scene.reducedMotion();

      const dph = (t % 24) / 24;
      const open = dph < 0.035 && !calm;
      setAttr(drainLed, "data-on", dph < 0.06 ? "" : null);
      for (const p of drainPs) {
        if (!open) {
          fade(p.el, "0");
          continue;
        }
        const u = (dph / 0.035 + p.seed) % 1;
        const [x, y] = iso(
          [
            (drainAt[0] ?? 0) + u * 6 + Math.sin(p.seed * 30) * 1.5,
            (drainAt[1] ?? 0) + Math.cos(p.seed * 20) * 2,
            (drainAt[2] ?? 0) - u * u * 4,
          ],
          P,
        );
        dot(p.el, x, y);
        p.el.setAttribute("r", ((0.4 + u * 1.8) * K * 0.5).toFixed(2));
        fade(p.el, (Math.sin(Math.PI * u) * 0.5).toFixed(2));
      }

      const leaking = has(ids.press, "seal_leak");
      leak.age = leaking ? Math.min(leak.age + dt, 90) : Math.max(0, leak.age - dt * 0.5);
      const pr = leak.age > 0 ? 4 + 5 * (1 - Math.exp(-leak.age / 12)) : 0;
      const pr2 = pr * 0.62;
      setAttr(leak.puddle, "d", pr ? discPath([8, 29], pr2, 19.05, P, 36) : "");
      setAttr(leak.sheen, "d", pr2 > 2 ? discPath([7.4, 28.4], pr2 * 0.45, 19.1, P, 24) : "");
      const ramZ = 76 - (Math.max(0, Math.min(RAM_FULL, ram)) / RAM_FULL) * RAM_TRAVEL;
      let splash = "";
      for (const p of leak.drops) {
        if (!leaking || calm) {
          fade(p.el, "0");
          continue;
        }
        const ph = (t * 0.55 + p.seed) % 1;
        const fall = ph < 0.35 ? 0 : ((ph - 0.35) / 0.65) ** 2;
        const z = ramZ - 0.4 - fall * (ramZ - 19.4);
        const [x, y] = iso([8, 32.2, z], P);
        dot(p.el, x, y);
        p.el.setAttribute("rx", "0.55");
        p.el.setAttribute("ry", (ph < 0.35 ? 0.4 + ph * 1.6 : 0.95).toFixed(2));
        fade(p.el, "0.95");
        if (ph > 0.96) splash = discPath([8, 32.2], 0.8 + (ph - 0.96) * 40, 19.1, P, 16);
      }
      setAttr(leak.splash, "d", splash);

      for (const h of hisses) h.hiss.draw(h.on() && !calm, t, P, h.at, h.dir);

      const sparking = has(ids.cnc, "tool_breakage", "spindle_seizure");
      for (const p of sparkPs) {
        const burst = (t * 1.3 + p.seed * 0.3) % 1;
        if (!sparking || calm || burst > 0.45) {
          fade(p.el, "0");
          continue;
        }
        const s = burst / 0.45;
        const a = p.seed * 6.283 + Math.floor(t * 1.3) * 2.1;
        const v = 10 + p.seed * 9;
        const at = (q: number) =>
          iso(
            [
              sparksAt[0] + Math.cos(a) * v * q,
              sparksAt[1] + Math.sin(a) * v * q,
              sparksAt[2] + 7 * q - 24 * q * q,
            ],
            P,
          );
        const [x0, y0] = at(Math.max(0, s - 0.08));
        const [x1, y1] = at(s);
        p.el.setAttribute(
          "d",
          `M${x0.toFixed(1)} ${y0.toFixed(1)}L${x1.toFixed(1)} ${y1.toFixed(1)}`,
        );
        fade(p.el, (1 - s).toFixed(2));
      }

      setAttr(
        cncScreenHead,
        "data-s",
        has(ids.cnc, "coolant_sensor_failure") && (calm || Math.sin(t * 6) > 0) ? "a" : null,
      );

      heat.draw(
        has(ids.cnc, "thermal_overload", "spindle_seizure") && !calm,
        t,
        P,
        [-294, -12, 116],
      );

      hpuHeat.draw(has(ids.press, "pump_failure") && !calm, t, P, [38, -14, 22]);
      for (const d of drives) {
        d.smoke.draw(has(d.id, "belt_slip") && !calm, t, P, d.at, [0.5, -0.3]);
        d.heat.draw(has(d.id, "drive_failure") && !calm, t, P, d.at);
      }

      for (const r of robotFx) {
        r.bleed.draw(has(r.id, "gripper_misgrip") && !calm, t, P, r.motion.state.tip, [0.4, 1]);
        const s = shoulderOf(r.motion.spec);
        r.heat.draw(has(r.id, "joint_overtemp") && !calm, t, P, [s[0] - 3, s[1], s[2] + 6]);
        const hit = has(r.id, "collision_stop");
        if (!hit) r.hit = -1;
        else if (r.hit < 0) r.hit = t;
      }

      const amp = calm ? 0 : 1;
      shake(
        ids.cnc,
        amp * (has(ids.cnc, "spindle_seizure") ? 0.5 : has(ids.cnc, "bearing_wear") ? 0.2 : 0),
        t,
      );
      for (const id of [ids.wash, ids.test]) {
        const worst = CONVEYOR_SHAKE.find(([fault]) => has(id, fault));
        shake(id, amp * (worst?.[1] ?? 0), t);
      }
      for (const r of robotFx)
        shake(r.id, r.hit < 0 ? 0 : amp * 0.8 * Math.exp(-(t - r.hit) * 4), t);
      if (has(ids.press, "valve_stuck")) shake(ids.press, amp * 0.12, t);
    },
  };
}
