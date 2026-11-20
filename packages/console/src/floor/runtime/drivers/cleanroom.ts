import { iso } from "@/floor/kit/iso";
import type { Vec3 } from "@/floor/kit/types";
import { $$, fade, nums, setAttr } from "../dom";
import { createHiss, createShimmer, fxLayer, hasFault, type Particle, pool } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { fanPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver } from "./driver";

interface CleanroomDriver extends MachineDriver {
  needle(name: string): number | undefined;
  airPu(assetId: string): number;
  humPu(assetId: string): number;
}

const DP_FULL = 60;
const HEPA_FULL = 600;
const FAN_RPS = 1.4;
const FALL = 16;
const DOOR_OPEN = 1.3;

export function createCleanroomDriver(scene: DriverScene): CleanroomDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, member: string): number => feed.num(id, member);
  const units = $$(svg, "[data-air]").map((el) => {
    const id = assetOf(el);
    const within = (sel: string) => $$(svg, `[data-asset="${id}"] ${sel}`);
    const [xs = "", ty = "0", tz = "0"] = (el.dataset.air ?? "").split("|");
    const terminals = xs.split(" ").filter(Boolean).map(Number);
    const fan = within("[data-fan]")[0];
    const door = within("[data-door]")[0];
    const layer = fxLayer(svg, id);
    return {
      id,
      terminals,
      ty: Number(ty),
      tz: Number(tz),
      streams: terminals.map(() => pool(el, 10, "path", "cr-stream") as readonly Particle[]),
      fan,
      fanAt: nums(fan?.dataset.fan),
      door,
      doorAt: nums(door?.dataset.door),
      doorLamp: within("[data-door-lamp]")[0],
      hum: within("[data-hum]")[0],
      pm: within("[data-pm]")[0],
      staff: within("[data-staff]")[0],
      foul: within("[data-foul]"),
      spin: 0,
      rate: 0,
      fall: 0,
      swing: 0,
      fanHeat: createShimmer(layer, 3, 2),
      roomHeat: createShimmer(layer, 4, 3),
      inleak: createHiss(layer),
    };
  });
  const byId = new Map(units.map((u) => [u.id, u]));
  const air = (id: string): number =>
    num(id, "fan_speed") > 1 ? clamp01(num(id, "airflow_fraction")) : 0;

  return {
    draw(dt, t, enabled) {
      const calm = scene.reducedMotion();
      for (const u of units) {
        const on = (fault: string) => enabled && hasFault(feed, u.id, fault);
        u.rate = ease(u.rate, (num(u.id, "fan_speed") / 100) * FAN_RPS, dt, 0.8, calm);
        if (!calm) u.spin += u.rate * PI2 * dt;
        if (u.fan) setAttr(u.fan, "d", fanPath(P, u.fanAt, u.spin));
        const [fx = 0, fy = 0, fz = 0] = u.fanAt;
        u.fanHeat.draw(on("supply_fan_degraded") && !calm, t, P, [fx, fy, fz]);

        const pu = air(u.id);
        if (!calm) u.fall += pu * FALL * dt;
        for (const [i, tx] of u.terminals.entries())
          for (const p of u.streams[i] ?? []) {
            if (!enabled || calm || pu < 0.02 || p.seed > 0.2 + pu) {
              fade(p.el, "0");
              continue;
            }
            const h = u.tz - 2;
            const s = (u.fall + p.seed * h * 3.7) % h;
            const x = tx + (((p.seed * 997) % 1) - 0.5) * 18;
            const y = u.ty + (((p.seed * 577) % 1) - 0.5) * 14;
            const a = iso([x, y, u.tz - s], P);
            const b = iso([x, y, u.tz - s - 4], P);
            setAttr(
              p.el,
              "d",
              `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`,
            );
            fade(p.el, (Math.sin((Math.PI * s) / h) * 0.5).toFixed(2));
          }

        u.swing = ease(u.swing, num(u.id, "door_open") > 0 ? DOOR_OPEN : 0, dt, 0.45, calm);
        if (u.door) {
          const [hx = 0, hy = 0, cx = 0, cy = 0, ox = 0, oy = 0, len = 0, h = 0] = u.doorAt;
          const dx = (cx * Math.cos(u.swing) + ox * Math.sin(u.swing)) * len;
          const dy = (cy * Math.cos(u.swing) + oy * Math.sin(u.swing)) * len;
          const pts: Vec3[] = [
            [hx, hy, 0],
            [hx + dx, hy + dy, 0],
            [hx + dx, hy + dy, h],
            [hx, hy, h],
          ];
          setAttr(
            u.door,
            "d",
            `M${pts
              .map((p) =>
                iso(p, P)
                  .map((v) => v.toFixed(1))
                  .join(" "),
              )
              .join("L")}Z`,
          );
        }
        setAttr(u.doorLamp, "data-s", on("door_left_open") && Math.sin(t * 6) > 0 ? "a" : null);
        const [hx = 0, hy = 0, cx = 0, cy = 0, ox = 0, oy = 0, len = 0, h = 0] = u.doorAt;
        u.inleak.draw(
          on("pressure_cascade_loss") && !calm,
          t,
          P,
          [hx + cx * len * 0.5, hy + cy * len * 0.5, h * 0.4],
          [ox, oy],
        );

        const pm =
          num(u.id, "running") > 0
            ? feed.num(u.id, "particle_action") > 0
              ? "r"
              : feed.num(u.id, "particle_alert") > 0
                ? "a"
                : "g"
            : null;
        setAttr(u.pm, "data-s", pm);
        const humFault = on("humidifier_failure") || on("humidifier_trip");
        setAttr(
          u.hum,
          "data-s",
          humFault
            ? Math.sin(t * 6) > 0
              ? "a"
              : null
            : num(u.id, "humidifier_output") > 1
              ? "g"
              : null,
        );
        if (u.staff) u.staff.style.opacity = num(u.id, "staffed") > 0 ? "1" : "0";
        const dirty = on("hepa_filter_loading") ? "0.85" : "0";
        for (const g of u.foul) g.style.opacity = dirty;
        u.roomHeat.draw(on("cooling_loss") && !calm, t, P, [u.terminals[0] ?? 0, u.ty + 40, 14]);
      }
    },
    bar(id) {
      return byId.has(id) ? clamp01(num(id, "fan_speed") / 100) : undefined;
    },
    needle(name) {
      const [id = "", dial] = name.split(":");
      if (!byId.has(id)) return undefined;
      return dial === "dp"
        ? num(id, "differential_pressure") / DP_FULL
        : num(id, "hepa_filter_dp") / HEPA_FULL;
    },
    airPu: air,
    humPu: (id) => clamp01(num(id, "humidifier_output") / 100),
  };
}
