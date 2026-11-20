import { iso } from "@/floor/kit/iso";
import type { Projection, Vec3 } from "@/floor/kit/types";
import { $, $$, fade, make } from "./dom";
import type { FloorFeed } from "./feed";

export interface Particle {
  readonly el: SVGElement;
  readonly seed: number;
}

export const hasFault = (feed: FloorFeed, id: string, ...names: string[]): boolean =>
  feed.faults(id).some((fault) => names.includes(fault));

export function fxLayer(svg: SVGSVGElement, id: string): SVGElement {
  const slot = $(svg, `[data-fx-slot="${id}"]`);
  if (slot) return slot;
  const gs = $$(svg, `[data-asset="${id}"]`);
  return make("g", { class: "sf-fx" }, gs[gs.length - 1]);
}

export function pool(
  layer: Element,
  n: number,
  tag: "circle" | "path" | "ellipse",
  cls: string,
): Particle[] {
  return Array.from({ length: n }, (_, i) => ({
    el: make(tag, { class: cls }, layer),
    seed: (i * 0.618) % 1,
  }));
}

function hide(ps: readonly Particle[]): void {
  for (const p of ps) fade(p.el, "0");
}

export function dot(el: SVGElement, x: number, y: number): void {
  el.setAttribute("cx", x.toFixed(1));
  el.setAttribute("cy", y.toFixed(1));
}

export function createShaker(svg: SVGSVGElement) {
  const shakers = new Map<string, SVGElement[]>();
  return (id: string, amp: number, t: number): void => {
    let parts = shakers.get(id);
    if (!parts) {
      parts = $$(svg, `[data-asset="${id}"] > *:not(.iso-halo):not(.sf-alarm):not(.sf-fx)`);
      shakers.set(id, parts);
    }
    const v = amp
      ? `${(Math.sin(t * 71) * amp).toFixed(2)}px ${(Math.cos(t * 53) * amp * 0.6).toFixed(2)}px`
      : "";
    for (const el of parts) if (el.style.translate !== v) el.style.translate = v;
  };
}

export function createHiss(layer: Element, kind: "hiss" | "frost" | "smoke" = "hiss") {
  const frost = kind !== "hiss";
  const ps = pool(layer, 8, "circle", kind === "smoke" ? "sf-hiss sf-smoke" : "sf-hiss");
  return {
    draw(on: boolean, t: number, P: Projection, at: Vec3, dir: readonly [number, number]): void {
      if (!on) {
        hide(ps);
        return;
      }
      for (const p of ps) {
        const ph = (t * (frost ? 0.9 : 2.2) + p.seed) % 1;
        const wob = Math.sin(t * 7 + p.seed * 20) * 0.8;
        const [x, y] = iso(
          [at[0] + dir[0] * ph * 10 + wob, at[1] + dir[1] * ph * 8, at[2] + ph * (frost ? 5 : 2)],
          P,
        );
        dot(p.el, x, y);
        p.el.setAttribute("r", ((0.5 + ph * 2.6) * P.scale * 0.5).toFixed(2));
        fade(p.el, (Math.sin(Math.PI * ph) * (frost ? 0.6 : 0.55)).toFixed(2));
        p.el.classList.toggle("sf-frost", kind === "frost");
      }
    },
  };
}

export function createShimmer(layer: Element, n = 4, spread = 5) {
  const ps = pool(layer, n, "path", "sf-heat");
  return {
    draw(on: boolean, t: number, P: Projection, at: Vec3): void {
      ps.forEach((p, i) => {
        if (!on) {
          fade(p.el, "0");
          return;
        }
        const ph = (t * 0.35 + i / ps.length) % 1;
        const bx = at[0] + i * spread;
        const base = at[2] + ph * 22;
        const pts = Array.from({ length: 7 }, (_, j) =>
          iso([bx + Math.sin(t * 3 + j * 0.9 + i) * 1.4, at[1], base + j * 2.2], P),
        );
        p.el.setAttribute(
          "d",
          `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}`,
        );
        fade(p.el, (Math.sin(Math.PI * ph) * 0.55).toFixed(2));
      });
    },
  };
}
