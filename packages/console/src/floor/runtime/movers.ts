/**
 * Event motion for discrete units (totes, racks, cartons, cases): a station's count steps, and one
 * unit leaves it along a world path. `createSteps` turns counts into steps (the first reading only
 * seeds), capped so a burst at high sim speed never piles units up; `createMovers` carries pooled
 * `[data-mover="<kind>:<i>"]` groups (drawn at the world origin) along their paths. Wherever
 * `hookZ` gives a hoist height, a unit's `[data-cable="<half width>,<height>"]` path draws its sling
 * and the cable up to the hoist.
 */
import { iso } from "@/floor/kit/iso";
import type { Projection, Vec3 } from "@/floor/kit/types";
import { $$, setAttr } from "./dom";

export function createSteps(cap = 3) {
  const last = new Map<string, number>();
  return {
    /** Units counted since the last call for `key`, at most `cap`; 0 on the first reading. */
    take(key: string, value: number, per = 1): number {
      const prev = last.get(key);
      last.set(key, value);
      if (prev === undefined || value < prev) return 0;
      return Math.min(cap, Math.floor(value / per) - Math.floor(prev / per));
    },
    reset(): void {
      last.clear();
    },
  };
}

interface Trip {
  readonly path: readonly Vec3[];
  readonly lens: readonly number[];
  readonly fam: string;
  s: number;
}

interface Movers {
  /**
   * Sends one unit along `path`, setting off after `delay` seconds (it counts as in flight while it
   * waits); false when every unit of the kind is busy.
   */
  send(kind: string, path: readonly Vec3[], fam?: string, delay?: number): boolean;
  /** Units of `kind` in flight whose path ends within 1 unit of `to`. */
  inFlight(kind: string, to?: Vec3): number;
  draw(dt: number): void;
  clear(): void;
}

export function createMovers(
  svg: SVGSVGElement,
  P: Projection,
  speedOf: (kind: string) => number,
  hookZ: (p: Vec3) => number | null = () => null,
): Movers {
  const [ox, oy] = iso([0, 0, 0], P);
  const local = (x: number, y: number, z: number) => {
    const [sx, sy] = iso([x, y, z], P);
    return `${sx.toFixed(2)} ${sy.toFixed(2)}`;
  };
  const units = $$(svg, "[data-mover]").map((el) => ({
    el,
    kind: (el.dataset.mover ?? "").split(":")[0] ?? "",
    tag: el.querySelector<SVGElement>("[data-tag]"),
    cable: el.querySelector<SVGElement>("[data-cable]"),
    trip: null as Trip | null,
  }));
  const place = (u: (typeof units)[number], p: Vec3) => {
    const [x, y] = iso(p, P);
    setAttr(u.el, "transform", `translate(${(x - ox).toFixed(2)} ${(y - oy).toFixed(2)})`);
    if (!u.cable) return;
    const hook = hookZ(p);
    const [w = 0, h = 0] = (u.cable.dataset.cable ?? "").split(",").map(Number);
    setAttr(
      u.cable,
      "d",
      hook === null
        ? ""
        : `M${local(-w, 0, h)}L${local(0, 0, h + 4)}L${local(w, 0, h)}M${local(0, 0, h + 4)}L${local(0, 0, hook - p[2])}`,
    );
  };
  return {
    send(kind, path, fam = "", delay = 0) {
      const u = units.find((v) => v.kind === kind && !v.trip);
      if (!u || path.length < 2) return false;
      const lens = [0];
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1] as Vec3;
        const b = path[i] as Vec3;
        lens.push((lens[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
      }
      u.trip = { path, lens, fam, s: -delay * speedOf(kind) };
      setAttr(u.tag, "data-fam", fam || null);
      place(u, path[0] as Vec3);
      setAttr(u.el, "data-on", delay > 0 ? null : "");
      return true;
    },
    inFlight(kind, to) {
      return units.filter((u) => {
        if (u.kind !== kind || !u.trip) return false;
        if (!to) return true;
        const end = u.trip.path[u.trip.path.length - 1] as Vec3;
        return Math.hypot(end[0] - to[0], end[1] - to[1]) < 1;
      }).length;
    },
    draw(dt) {
      for (const u of units) {
        const trip = u.trip;
        if (!trip) continue;
        trip.s += speedOf(u.kind) * dt;
        if (trip.s < 0) continue;
        setAttr(u.el, "data-on", "");
        const total = trip.lens[trip.lens.length - 1] ?? 0;
        if (trip.s >= total) {
          u.trip = null;
          setAttr(u.el, "data-on", null);
          continue;
        }
        let i = 1;
        while (i < trip.lens.length - 1 && (trip.lens[i] ?? 0) < trip.s) i++;
        const a = trip.path[i - 1] as Vec3;
        const b = trip.path[i] as Vec3;
        const lo = trip.lens[i - 1] ?? 0;
        const f = (trip.s - lo) / ((trip.lens[i] ?? 0) - lo || 1);
        place(u, [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
      }
    },
    clear() {
      for (const u of units) {
        u.trip = null;
        setAttr(u.el, "data-on", null);
      }
    },
  };
}
