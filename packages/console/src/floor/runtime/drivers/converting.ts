/**
 * The web and packing machines: the coater's web (backing film to the die, coated after it, marks
 * moving at line speed; a streak, a flutter or a break when those faults are active), the cutter's
 * burr chips, the pouching jaws, the cartoner's blank magazine, the case packer's label arm.
 */
import { iso, slabOf, solidSvg } from "@/floor/kit/iso";
import type { Vec3 } from "@/floor/kit/types";
import { $, $$, fade, make, nums, setAttr } from "../dom";
import { createHiss, dot, fxLayer, hasFault, pool } from "../fx-kit";
import { clamp01, ease } from "../math";
import { assetOf, type DriverScene, type MachineDriver, vec3 } from "./driver";
import { createThread } from "./thread";

type Shake = (assetId: string, amp: number, t: number) => void;

const quad = (pts: readonly Vec3[], P: Parameters<typeof iso>[1]): string =>
  `M${pts
    .map((p) =>
      iso(p, P)
        .map((v) => v.toFixed(1))
        .join(" "),
    )
    .join("L")}Z`;

interface ConvertingDriver extends MachineDriver {
  needle(name: string): number | undefined;
}

export function createConvertingDriver(scene: DriverScene, shake: Shake): ConvertingDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, m: string): number => feed.num(id, m);
  const within = (id: string, sel: string) => $(svg, `[data-asset="${id}"] ${sel}`);
  const making = (id: string): boolean => {
    const station = feed.station(id);
    return station ? station.state === "running" : num(id, "running") > 0;
  };
  const webs = $$(svg, "[data-web]").map((el) => {
    const id = assetOf(el);
    return {
      id,
      thread: createThread(el.closest("[data-asset]") ?? svg, nums(el.dataset.web)),
      half: Number(el.dataset.half) || 10,
      die: Number(el.dataset.die) || 0,
      brk: vec3(within(id, "[data-break]")?.dataset.break),
      streak: vec3(within(id, "[data-streak]")?.dataset.streak),
      film: make("path", { class: "pf-film-web" }, el),
      coat: make("path", { class: "pf-coat-web" }, el),
      marks: make("path", { class: "pf-web-marks" }, el),
      line: make("path", { class: "pf-streak" }, el),
      speed: 0,
      phase: 0,
    };
  });
  const cutters = $$(svg, "[data-chips]").map((el) => {
    const id = assetOf(el);
    return {
      id,
      at: vec3(el.dataset.chips),
      chips: pool(fxLayer(svg, id), 4, "circle", "pf-chip"),
    };
  });
  const pouches = $$(svg, "[data-printer]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    return {
      id,
      at: vec3(el.dataset.printer),
      jaws: $$(svg, `[data-asset="${id}"] [data-jaw]`),
      smoke: createHiss(layer, "smoke"),
      stroke: 0,
    };
  });
  const cartoners = $$(svg, "[data-magazine]").map((el) => {
    const id = assetOf(el);
    const layer = fxLayer(svg, id);
    return {
      id,
      box: nums(el.dataset.magazine),
      stack: make("g", {}, el),
      hiss: createHiss(layer),
      h: -1,
    };
  });
  const packers = $$(svg, "[data-labelarm]").map((el) => ({
    id: assetOf(el),
    el,
    count: -1,
    out: 0,
  }));

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      const on = (id: string, ...f: string[]) => enabled && hasFault(feed, id, ...f);
      for (const w of webs) {
        const full = feed.param(w.id, "line_speed_m_min", 42) || 42;
        const target = making(w.id) ? clamp01(num(w.id, "line_speed") / full) : 0;
        w.speed = ease(w.speed, target, dt, 0.8, still);
        if (!still) w.phase = (w.phase + w.speed * 0.9 * dt) % 1;
        const broken = on(w.id, "web_break");
        const flutter = on(w.id, "tension_drift") && !still ? 0.9 : 0;
        const at = (x: number, z: number, y: number, k: number): Vec3 => [
          x,
          y,
          z + (k === 1 ? Math.sin(t * 9 + x * 0.3) * flutter : 0),
        ];
        let film = "";
        let coat = "";
        let marks = "";
        const pts = w.thread.points();
        pts.forEach(([x1, z1], i) => {
          const [x0, z0] = pts[i - 1] ?? [x1, z1];
          if (i === 0 || (broken && x0 >= w.brk[0])) return;
          const xe = broken ? Math.min(x1, w.brk[0]) : x1;
          const ze = z0 + ((z1 - z0) * (xe - x0)) / (x1 - x0 || 1);
          const d = quad(
            [
              at(x0, z0, -w.half, i),
              at(xe, ze, -w.half, i),
              at(xe, ze, w.half, i),
              at(x0, z0, w.half, i),
            ],
            P,
          );
          if (x0 >= w.die) coat += d;
          else film += d;
          for (let m = x0 + ((((w.phase * 12 - x0) % 12) + 12) % 12); m < xe; m += 12) {
            const mz = z0 + ((z1 - z0) * (m - x0)) / (x1 - x0 || 1);
            const [ax, ay] = iso([m, -w.half, mz + 0.2], P);
            const [bx, by] = iso([m, w.half, mz + 0.2], P);
            marks += `M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`;
          }
        });
        setAttr(w.film, "d", film);
        setAttr(w.coat, "d", coat);
        setAttr(w.marks, "d", w.speed > 0.02 ? marks : "");
        const streak = on(w.id, "die_streak");
        const end = broken ? w.brk[0] : (pts[pts.length - 1]?.[0] ?? 0);
        const [sx, sy] = iso([w.streak[0], w.streak[1], w.streak[2] + 0.3], P);
        const [ex, ey] = iso([end, w.streak[1], w.streak[2] - 2 + 0.3], P);
        setAttr(
          w.line,
          "d",
          streak ? `M${sx.toFixed(1)} ${sy.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}` : "",
        );
        shake(w.id, on(w.id, "drive_failure") && !still ? 0.2 : 0, t);
      }
      for (const c of cutters) {
        const chipping = on(c.id, "die_wear", "misregister") && making(c.id) && !still;
        c.chips.forEach((p) => {
          if (!chipping) {
            fade(p.el, "0");
            return;
          }
          const ph = (t * 1.3 + p.seed) % 1;
          const [x, y] = iso([c.at[0] + p.seed * 3, c.at[1], c.at[2] + 8 - ph * 8], P);
          dot(p.el, x, y);
          p.el.setAttribute("r", (P.scale * 0.5).toFixed(2));
          fade(p.el, "0.9");
        });
        shake(c.id, on(c.id, "die_cylinder_seizure") && !still ? 0.35 : 0, t);
      }
      for (const p of pouches) {
        const rate = making(p.id) ? clamp01(num(p.id, "pouches_per_min") / 335) : 0;
        if (!still) p.stroke = (p.stroke + rate * dt) % 1;
        const gap = 1.6 * (0.5 + 0.5 * Math.cos(p.stroke * Math.PI * 2));
        for (const j of p.jaws) {
          const [dx, dy] = iso([Number(j.dataset.jaw) * gap, 0, 0], P);
          const [ox, oy] = iso([0, 0, 0], P);
          setAttr(j, "transform", `translate(${(dx - ox).toFixed(2)} ${(dy - oy).toFixed(2)})`);
          const drift = Math.abs(num(p.id, "seal_jaw_1_temp") - num(p.id, "seal_setpoint_degc"));
          setAttr(j, "data-s", on(p.id, "jaw_heater_drift") && drift > 3 ? "hot" : null);
        }
        p.smoke.draw(on(p.id, "seal_bar_burnout") && !still, t, P, [0, 0, 28], [0.2, 0.4]);
        setAttr(
          within(p.id, "[data-printer]"),
          "data-s",
          on(p.id, "printer_fault") ? "fault" : null,
        );
      }
      for (const c of cartoners) {
        const [x = 0, y = 0, z = 0, w = 0, d = 0, hmax = 0] = c.box;
        const h = Math.round(clamp01(num(c.id, "blank_magazine_level_pct") / 100) * hmax * 2) / 2;
        if (h !== c.h) {
          c.h = h;
          c.stack.innerHTML =
            h > 0
              ? solidSvg(slabOf({ x, y, w, d, r: 0.3 }, z, h, P, 2, 0.1), {
                  tone: "hi",
                  className: "pf-blank",
                })
              : "";
        }
        setAttr(c.stack, "data-s", on(c.id, "blank_misfeed") ? "jam" : null);
        c.hiss.draw(on(c.id, "vacuum_loss") && !still, t, P, [x + w / 2, y + d, z + h], [0.3, 0.6]);
        shake(c.id, on(c.id, "cam_drive_failure") && !still ? 0.3 : 0, t);
      }
      for (const k of packers) {
        const cases = feed.station(k.id)?.good ?? 0;
        if (k.count >= 0 && cases > k.count) k.out = 1;
        k.count = cases;
        k.out = on(k.id, "label_applicator_jam") ? 1 : Math.max(0, k.out - dt * 1.5);
        const [dx, dy] = iso([k.out * 3, 0, 0], P);
        const [ox, oy] = iso([0, 0, 0], P);
        setAttr(k.el, "transform", `translate(${(dx - ox).toFixed(2)} ${(dy - oy).toFixed(2)})`);
        shake(k.id, on(k.id, "case_erector_jam", "erector_drive_failure") && !still ? 0.25 : 0, t);
      }
    },
    bar(id) {
      if (webs.some((w) => w.id === id)) return clamp01(num(id, "rack_progress") / 100);
      if (cutters.some((c) => c.id === id)) {
        const rated =
          (feed.param(id, "rated_speed_m_min", 50) * 1000) /
          (feed.param(id, "pitch_mm", 150) || 150);
        return clamp01(num(id, "cuts_per_min") / (rated * 1.15));
      }
      if (pouches.some((p) => p.id === id)) return clamp01(num(id, "pouches_per_min") / 400);
      if (cartoners.some((c) => c.id === id))
        return clamp01(num(id, "blank_magazine_level_pct") / 100);
      if (packers.some((k) => k.id === id)) return clamp01(num(id, "tape_remaining_pct") / 100);
      return undefined;
    },
    needle(name) {
      const [id = "", dial] = name.split(":");
      if (dial === "nip" && webs.some((w) => w.id === id))
        return num(id, "laminator_nip_pressure") / 10;
      if (dial === "air" && packers.some((k) => k.id === id)) return num(id, "air_supply_bar") / 10;
      return undefined;
    },
  };
}
