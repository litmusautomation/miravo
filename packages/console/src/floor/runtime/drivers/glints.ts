import type { Flow } from "@/floor/geometry/pipes";
import { depthOf, iso } from "@/floor/kit/iso";
import type { Vec3 } from "@/floor/kit/types";
import { $, $$, make } from "../dom";
import { ease } from "../math";
import type { FloorScene } from "../scene";

let gradientSeq = 0;

interface Glints {
  draw(dt: number): void;
}

export function createGlints(
  scene: Pick<FloorScene, "svg" | "P" | "flows" | "reducedMotion">,
  speedOf: (flow: { readonly id: string; readonly medium: string }) => number,
): Glints {
  const { svg, P } = scene;
  const K = P.scale;
  const groups = $$(svg, "[data-flows]")
    .map((el) => ({ el, from: Number(el.dataset.depth ?? Number.NEGATIVE_INFINITY) }))
    .sort((a, b) => a.from - b.from);
  const bySlot = new Map($$(svg, "[data-flows]").map((el) => [Number(el.dataset.flows), el]));
  const byPiece = new Map<string, SVGElement>();
  for (const el of $$(svg, "[data-fl]")) byPiece.set(`${el.dataset.fl}|${el.dataset.fs}`, el);
  const layered = groups.length > 1 && [...bySlot.keys()].every(Number.isFinite);
  const pieceSlot = (slots: Flow["slots"], u: number): number =>
    (slots.find(([to]) => u <= to) ?? slots[slots.length - 1])?.[1] ?? 0;
  const slotOf = (
    id: string,
    p: Vec3,
    slots: Flow["slots"],
    u: number,
    half: number,
  ): SVGElement | undefined => {
    if (layered && slots.length) {
      const n = Math.max(...[u - half, u, u + half].map((v) => pieceSlot(slots, v)));
      return byPiece.get(`${id}|${n}`) ?? bySlot.get(n) ?? groups[groups.length - 1]?.el;
    }
    const d = depthOf(p, P);
    let el = groups[0]?.el;
    for (const g of groups) if (g.from <= d) el = g.el;
    return el;
  };
  const along = (
    lens: readonly number[],
    path: readonly Vec3[],
    s: number,
  ): readonly [at: Vec3, angle: number] => {
    let i = 1;
    while (i < lens.length - 1 && (lens[i] ?? 0) < s) i++;
    const lo = lens[i - 1] ?? 0;
    const t = (s - lo) / ((lens[i] ?? 0) - lo || 1);
    const a = path[i - 1] as Vec3;
    const b = path[i] as Vec3;
    const [ax, ay] = iso(a, P);
    const [bx, by] = iso(b, P);
    let angle = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
    if (angle > 90) angle -= 180;
    if (angle <= -90) angle += 180;
    return [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], angle];
  };
  const flows = scene.flows
    .filter((f) => f.path.length > 1)
    .map((f) => {
      const lens = [0];
      for (let i = 1; i < f.path.length; i++) {
        const a = f.path[i - 1] as Vec3;
        const b = f.path[i] as Vec3;
        lens.push((lens[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
      }
      const L = lens[lens.length - 1] ?? 0;
      return {
        f,
        lens,
        L,
        phase: 0,
        speed: 0,
        glints: Array.from({ length: Math.max(2, Math.round(L / 22)) }, () =>
          make(
            "ellipse",
            { class: "sf-glint", "data-medium": f.medium },
            (f.group ? $(svg, `[data-glints="${f.group}"]`) : undefined) ?? groups[0]?.el,
          ),
        ),
      };
    });

  const defs = $(svg, "defs") ?? make("defs", {}, svg);
  const gradients = new Map<string, string>();
  for (const fl of flows) {
    const first = fl.glints[0];
    if (!first || gradients.has(fl.f.medium)) continue;
    const id = `sf-glint-${gradientSeq++}`;
    const tint = getComputedStyle(first).fill;
    const grad = make("radialGradient", { id }, defs);
    for (const [offset, opacity] of [
      ["0", "0.85"],
      ["0.45", "0.5"],
      ["1", "0"],
    ] as const) {
      const stop = make("stop", { offset, "stop-opacity": opacity }, grad);
      stop.style.stopColor = tint;
    }
    gradients.set(fl.f.medium, `url(#${id})`);
  }
  for (const fl of flows)
    for (const g of fl.glints) g.style.fill = gradients.get(fl.f.medium) ?? "";

  return {
    draw(dt) {
      const still = scene.reducedMotion();
      for (const fl of flows) {
        fl.speed = ease(fl.speed, speedOf(fl.f), dt, 0.8, still);
        if (!still) fl.phase = (fl.phase + fl.speed * dt) % fl.L;
        fl.glints.forEach((g, i) => {
          const s = (fl.phase + (i * fl.L) / fl.glints.length) % fl.L;
          const u = fl.f.reverse ? fl.L - s : s;
          const [at, angle] = along(fl.lens, fl.f.path, u);
          const [sx, sy] = iso(at, P);
          const [head, tail] = fl.f.reverse ? [fl.f.capped[1], fl.f.capped[0]] : fl.f.capped;
          const fade = Math.max(
            0,
            Math.min(1, (s - (head ? fl.f.r : 0)) / 8, (fl.L - s - (tail ? fl.f.r : 0)) / 8),
          );
          const lift = fl.f.r * K * 0.35 * Math.cos((angle * Math.PI) / 180);
          const cx = sx + lift * Math.sin((angle * Math.PI) / 180);
          const cy = sy - lift * Math.cos((angle * Math.PI) / 180);
          g.setAttribute("cx", cx.toFixed(2));
          g.setAttribute("cy", cy.toFixed(2));
          g.setAttribute("rx", (fl.f.r * K * 1.35).toFixed(2));
          g.setAttribute("ry", (fl.f.r * K * 0.55).toFixed(2));
          g.setAttribute(
            "transform",
            `rotate(${angle.toFixed(2)} ${cx.toFixed(2)} ${cy.toFixed(2)})`,
          );
          g.style.opacity = (fade * 0.9 * Math.min(1, fl.speed / 3)).toFixed(2);
          const slot =
            groups.length > 1 && !fl.f.group
              ? slotOf(fl.f.id, at, fl.f.slots, u, fl.f.r)
              : undefined;
          if (slot && g.parentNode !== slot) slot.append(g);
        });
      }
    },
  };
}
