import { translateAlong } from "@/floor/kit/iso";
import { $$ } from "./dom";
import type { FloorScene } from "./scene";

interface Intro {
  draw(now: number): void;
  lampTest(): boolean;
  done(): boolean;
}

const LIFT = 6;
const FADE_S = 0.9;
const STAGGER_S = 0.035;

const easeOut = (u: number): number => 1 - (1 - u) ** 3;

export function createIntro(scene: FloorScene, start: number): Intro {
  const { svg, P } = scene;
  const groups = $$(svg, "[data-intro]").map((g) => ({ g, i: +(g.dataset.intro ?? 0) }));
  let done = scene.reducedMotion();
  return {
    lampTest: () => false,
    done: () => done,
    draw(now) {
      if (done) return;
      const t = (now - start) / 1000;
      let busy = false;
      for (const { g, i } of groups) {
        const u = (t - i * STAGGER_S) / FADE_S;
        if (u >= 1) {
          if (g.hasAttribute("transform")) {
            g.removeAttribute("transform");
            g.style.opacity = "";
          }
          continue;
        }
        busy = true;
        const k = easeOut(Math.max(0, u));
        g.setAttribute("transform", translateAlong(P, [0, 0, LIFT * (1 - k)]));
        g.style.opacity = String(k);
      }
      done = !busy;
    },
  };
}
