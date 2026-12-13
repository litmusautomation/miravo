/**
 * Curing rooms: as many racks stand in their slots as the room's hold reports (`units_held`, less
 * racks still rolling in through the door). Racks keep their slot: a new rack takes the next free
 * slot and the oldest leaves from its own, so the slots fill as a ring, and the oldest carries its
 * product tag. The fan-coil fans turn while the circulation fan runs, the heater grille glows with
 * the heater's output, the personnel door swings open with `door_open`, and the room HMI bar is
 * the oldest lot's cure progress.
 */
import { iso } from "@/floor/kit/iso";
import { $, $$, nums, setAttr } from "../dom";
import type { FloorFeed } from "../feed";
import { createHiss, fxLayer, hasFault } from "../fx-kit";
import { clamp01, ease, PI2 } from "../math";
import { fanPath } from "../shapes";
import { assetOf, type DriverScene, type MachineDriver } from "./driver";

type Shake = (assetId: string, amp: number, t: number) => void;

/**
 * The oldest lot's share of its dwell earned as qualifying cure. It holds still while the room is
 * out of cure control: cured hours stop and the hours left stop with them.
 */
export function cureProgress(feed: FloorFeed, id: string): number {
  const cured = feed.num(id, "oldest_lot_cured_h");
  const left = feed.num(id, "next_release_h");
  return cured + left > 0 ? clamp01(cured / (cured + left)) : 0;
}

interface CuringDriver extends MachineDriver {
  needle(name: string): number | undefined;
}

export function createCuringDriver(
  scene: DriverScene,
  shake: Shake,
  familyOf: (assetId: string) => string,
  inbound: (assetId: string) => number,
): CuringDriver {
  const { svg, P, feed } = scene;
  const num = (id: string, m: string): number => feed.num(id, m);
  const rooms = $$(svg, "[data-roomdoor]").map((door) => {
    const id = assetOf(door);
    const slots = $$(svg, `[data-asset="${id}"] [data-rackslot]`).sort(
      (a, b) => Number(a.dataset.rackslot) - Number(b.dataset.rackslot),
    );
    const [dx = 0, dy = 0, dw = 0] = nums(door.dataset.roomdoor);
    return {
      id,
      slots,
      tags: slots.map((sl) => sl.querySelector<SVGElement>("[data-tag]")),
      head: 0,
      fans: $$(svg, `[data-asset="${id}"] [data-cfan]`).map((el) => ({
        el,
        at: nums(el.dataset.cfan),
      })),
      heater: $(svg, `[data-asset="${id}"] [data-heater]`),
      door,
      dx,
      dy,
      dw,
      draft: createHiss(fxLayer(svg, id), "frost"),
      held: -1,
      rate: 0,
      spin: 0,
      open: 0,
    };
  });
  const byId = new Map(rooms.map((r) => [r.id, r]));

  return {
    draw(dt, t, enabled) {
      const still = scene.reducedMotion();
      for (const r of rooms) {
        const held = Math.max(0, Math.round(num(r.id, "units_held")) - inbound(r.id));
        const n = r.slots.length;
        if (held !== r.held && n) {
          if (r.held > held) r.head = (r.head + r.held - held) % n;
          r.held = held;
          for (const [i, sl] of r.slots.entries())
            setAttr(sl, "style", (i - r.head + n) % n < held ? null : "display:none");
        }
        const fam = held > 0 ? familyOf(r.id) || null : null;
        for (const [i, tg] of r.tags.entries()) setAttr(tg, "data-fam", i === r.head ? fam : null);
        const running = num(r.id, "circulation_fan_running") > 0;
        r.rate = ease(
          r.rate,
          running ? clamp01(num(r.id, "circulation_fan_speed") / 100) : 0,
          dt,
          1,
          still,
        );
        if (!still) r.spin += r.rate * 1.6 * PI2 * dt;
        for (const f of r.fans) setAttr(f.el, "d", fanPath(P, f.at, r.spin));
        const cap = feed.param(r.id, "heater_capacity_kw", 20) || 20;
        setAttr(
          r.heater,
          "style",
          `opacity:${clamp01(num(r.id, "heater_output_kw") / cap).toFixed(2)}`,
        );
        r.open = ease(r.open, num(r.id, "door_open") > 0 ? 1 : 0, dt, 0.4, still);
        const a = (r.open * Math.PI) / 2;
        const [hx, hy] = iso([r.dx, r.dy, 0], P);
        const [ex, ey] = iso([r.dx + Math.cos(a) * r.dw, r.dy - Math.sin(a) * r.dw, 0], P);
        const [tx, ty] = iso([r.dx + Math.cos(a) * r.dw, r.dy - Math.sin(a) * r.dw, 22], P);
        const [ux, uy] = iso([r.dx, r.dy, 22], P);
        setAttr(
          r.door,
          "d",
          `M${hx.toFixed(1)} ${hy.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}L${tx.toFixed(1)} ${ty.toFixed(1)}L${ux.toFixed(1)} ${uy.toFixed(1)}Z`,
        );
        const on = (f: string) => enabled && !still && hasFault(feed, r.id, f);
        r.draft.draw(on("door_left_open"), t, P, [r.dx + r.dw / 2, r.dy + 2, 8], [0.2, 1]);
        shake(r.id, on("circulation_fan_seizure") ? 0.15 : 0, t);
      }
    },
    bar(id) {
      return byId.has(id) ? cureProgress(feed, id) : undefined;
    },
    needle(name) {
      const [id = "", dial] = name.split(":");
      return byId.has(id) && dial === "t" ? num(id, "room_temperature") / 40 : undefined;
    },
  };
}
