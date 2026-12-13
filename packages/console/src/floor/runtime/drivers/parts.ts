/**
 * Member-driven parts any machine can carry, read from their own hooks: drive couplings that turn
 * (`data-agit`, at `member / full`, the continuous-motion scale of 1.6 turns a second at full),
 * sight tubes filled to a level (`data-sight` with `data-of`) and rolls sized by what is wound on
 * them (`data-roll`), and the material threaded over those rolls (`data-thread`, `y0, y1` then the
 * thread's nodes). The rate never follows sim speed; a paused engine freezes all of them.
 */
import { depthOf, iso, segment, solidSvg } from "@/floor/kit/iso";
import { disc, frameAlong } from "@/floor/kit/lathe";
import type { Projection, Vec3 } from "@/floor/kit/types";
import { $$, make, nums, setAttr } from "../dom";
import { clamp01, ease, PI2 } from "../math";
import { assetOf, type DriverScene } from "./driver";
import { createThread } from "./thread";

type Axis = "x" | "y" | "z";

const AXES: Readonly<Record<Axis, Vec3>> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

function stripes(
  P: Projection,
  axis: Axis,
  at: Vec3,
  len: number,
  r: number,
  angle: number,
): string {
  const o = depthOf([0, 0, 0], P);
  const view: Vec3 = [
    depthOf([1, 0, 0], P) - o,
    depthOf([0, 1, 0], P) - o,
    depthOf([0, 0, 1], P) - o,
  ];
  const a = AXES[axis];
  const u: Vec3 = axis === "z" ? [1, 0, 0] : [0, 0, 1];
  const v: Vec3 = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
  let d = "";
  for (let i = 0; i < 6; i++) {
    const t = angle + (i * PI2) / 6;
    const n: Vec3 = [
      u[0] * Math.cos(t) + v[0] * Math.sin(t),
      u[1] * Math.cos(t) + v[1] * Math.sin(t),
      u[2] * Math.cos(t) + v[2] * Math.sin(t),
    ];
    if (n[0] * view[0] + n[1] * view[1] + n[2] * view[2] < 0.15) continue;
    const p0: Vec3 = [at[0] + n[0] * r, at[1] + n[1] * r, at[2] + n[2] * r];
    d += segment(p0, [p0[0] + a[0] * len, p0[1] + a[1] * len, p0[2] + a[2] * len], P);
  }
  return d;
}

interface Parts {
  draw(dt: number): void;
  /** A drive's turning rate as a fraction of its full speed. */
  drivePu(assetId: string, member: string): number;
}

export function createParts(scene: DriverScene): Parts {
  const { svg, P, feed } = scene;
  const fullOf = (id: string, full: string | undefined): number => {
    const n = Number(full);
    return Number.isFinite(n) && n > 0 ? n : feed.param(id, full ?? "", 1) || 1;
  };
  const drives = $$(svg, "[data-agit]").map((el) => {
    const [x = 0, y = 0, z = 0, len = 0, r = 0] = nums(el.dataset.agit);
    return {
      el,
      id: assetOf(el),
      at: [x, y, z] as Vec3,
      len,
      r,
      axis: (el.dataset.axis ?? "z") as Axis,
      member: el.dataset.drive ?? "",
      full: el.dataset.full,
      pu: 0,
      turn: 0,
    };
  });
  const sights = $$(svg, "[data-sight][data-of]").map((el) => {
    const [x = 0, y = 0, z0 = 0, z1 = 0] = nums(el.dataset.sight);
    return {
      el,
      id: assetOf(el),
      x,
      y,
      z0,
      z1,
      of: el.dataset.of ?? "",
      full: Number(el.dataset.full) || 100,
      v: -1,
    };
  });
  const rolls = $$(svg, "[data-roll]").map((el) => {
    const [x = 0, y = 0, z = 0, len = 0, core = 0, full = 0] = nums(el.dataset.roll);
    return {
      el,
      body: make("g", {}, el),
      id: assetOf(el),
      at: [x, y, z] as Vec3,
      len,
      core,
      full,
      axis: (el.dataset.axis ?? "y") as Axis,
      of: el.dataset.of ?? "",
      fullOf: el.dataset.full,
      mode: el.dataset.mode,
      invert: el.dataset.invert !== undefined,
      r: -1,
    };
  });

  const threads = $$(svg, "[data-thread]").map((el) => {
    const [y0 = 0, y1 = 0, ...spec] = nums(el.dataset.thread);
    const owner = el.closest("[data-asset]") ?? svg;
    return { el, y0, y1, thread: createThread(owner, spec) };
  });

  return {
    draw(dt) {
      const still = scene.reducedMotion();
      for (const d of drives) {
        d.pu = ease(d.pu, clamp01(feed.num(d.id, d.member) / fullOf(d.id, d.full)), dt, 0.8, still);
        if (!still) d.turn += d.pu * 1.6 * PI2 * dt;
        setAttr(d.el, "d", stripes(P, d.axis, d.at, d.len, d.r, d.turn));
      }
      for (const s of sights) {
        const v = clamp01(feed.num(s.id, s.of) / s.full);
        if (Math.abs(v - s.v) < 0.002) continue;
        s.v = v;
        const top = s.z0 + (s.z1 - s.z0) * v;
        setAttr(s.el, "d", v > 0.01 ? segment([s.x, s.y, s.z0], [s.x, s.y, top], P) : "");
      }
      for (const r of rolls) {
        const raw = feed.num(r.id, r.of) / fullOf(r.id, r.fullOf);
        const f = clamp01(r.invert ? 1 - raw : raw);
        const radius =
          r.mode === "ratio"
            ? Math.max(r.core, r.full * f)
            : Math.sqrt(r.core ** 2 + (r.full ** 2 - r.core ** 2) * f);
        if (Math.abs(radius - r.r) < 0.15) continue;
        r.r = radius;
        r.el.dataset.r = radius.toFixed(2);
        const F = frameAlong(r.at, AXES[r.axis]);
        r.body.innerHTML =
          solidSvg(disc(0, r.len, radius, F, P), { tone: "hi", className: "pf-wound" }) +
          solidSvg(disc(-0.6, r.len + 0.6, r.core, F, P), { tone: "mid" });
      }
      for (const t of threads) {
        const pts = t.thread.points();
        let d = "";
        for (let i = 1; i < pts.length; i++) {
          const [x0 = 0, z0 = 0] = pts[i - 1] ?? [];
          const [x1 = 0, z1 = 0] = pts[i] ?? [];
          const quad: Vec3[] = [
            [x0, t.y0, z0],
            [x1, t.y0, z1],
            [x1, t.y1, z1],
            [x0, t.y1, z0],
          ];
          d += `M${quad
            .map((p) =>
              iso(p, P)
                .map((v) => v.toFixed(1))
                .join(" "),
            )
            .join("L")}Z`;
        }
        setAttr(t.el, "d", d);
      }
    },
    drivePu(id, member) {
      return drives.find((d) => d.id === id && d.member === member)?.pu ?? 0;
    },
  };
}
