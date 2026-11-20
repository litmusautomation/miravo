import { cylinder, solidSvg, translateAlong } from "@/floor/kit/iso";
import type { SmartFactoryIds } from "@/floor/layouts/smart-factory/assets";
import { $, $$, nums, setAttr } from "./dom";
import {
  chuteZ,
  FEED_END,
  PRESSED_H,
  type PressCellState,
  RAM_FULL,
  RAM_TRAVEL,
  TOUCH,
} from "./press-cell";
import type { FloorScene } from "./scene";
import { workpiece } from "./shapes";

interface PressRender {
  draw(t: number): void;
}

const DIE_PART = { x: -3.5, y: 10, w: 7, d: 10, r: 1 } as const;
const DIE_Z = 24;

export function createPressRender(
  scene: FloorScene<SmartFactoryIds>,
  state: PressCellState,
  shake: (assetId: string, amp: number, t: number) => void,
): PressRender {
  const { svg, P } = scene;
  const rams = $$(svg, '[data-move="press-ram"]');
  const stubs = $$(svg, "[data-colstub]");
  const rod = $(svg, '[data-rod="press"]');
  const dieEl = $(svg, '[data-work="press"]');
  const loaderG = $(svg, '[data-move="loader"]');
  const loaderPart = $(svg, "[data-push-part]");
  const loaderEye = $(svg, "[data-feed-eye]");
  const unloaderG = $(svg, '[data-move="unloader"]');
  const unloaderLift = unloaderG ? $(unloaderG, "[data-lift]") : null;
  const unloaderPart = $(svg, "[data-pull-part]");
  const chutePart = $(svg, "[data-chute-part]");
  let drawnH: string | null = null;

  return {
    draw(t) {
      const { ram, loader, unloader, chute, die } = state;
      const off = -(Math.max(0, Math.min(RAM_FULL, ram)) / RAM_FULL) * RAM_TRAVEL;
      for (const g of rams) setAttr(g, "transform", translateAlong(P, [0, 0, off]));
      const top = 84 + off;
      for (const g of stubs) {
        const [x = 0, y = 0] = nums(g.dataset.colstub);
        g.innerHTML = solidSvg(cylinder(x, y, 3.2, top, 92 - top, P, 20), {
          tone: "mid",
          crease: "none",
        });
      }
      if (rod)
        rod.innerHTML = solidSvg(cylinder(0, 15, 4.6, top, 92 - top, P, 28), {
          tone: "hi",
          crease: "none",
        });

      setAttr(loaderEye, "data-s", loader.lead ? "g" : null);
      setAttr(loaderG, "transform", loader.x ? translateAlong(P, [loader.x, 0, 0]) : null);
      setAttr(loaderPart, "data-on", loader.phase === "push" ? "" : null);
      setAttr(loaderPart, "transform", translateAlong(P, [FEED_END + loader.x, 0, 0]));

      setAttr(unloaderG, "transform", translateAlong(P, [unloader.x, 0, 0]));
      setAttr(unloaderLift, "transform", translateAlong(P, [0, 0, unloader.z]));
      const pulling = unloader.phase === "push";
      setAttr(unloaderPart, "data-on", pulling ? "" : null);
      setAttr(
        unloaderPart,
        "transform",
        translateAlong(P, [Math.max(0, unloader.x - TOUCH), 0, 0]),
      );

      setAttr(chutePart, "data-on", chute.x !== null ? "" : null);
      if (chute.x !== null)
        setAttr(chutePart, "transform", translateAlong(P, [chute.x, 0, chuteZ(chute.x)]));

      setAttr(dieEl, "data-on", die.has && loader.phase !== "push" && !pulling ? "" : null);
      if (die.has && die.h !== null && dieEl && drawnH !== die.h) {
        drawnH = die.h;
        dieEl.innerHTML = workpiece(DIE_PART, DIE_Z, Math.max(PRESSED_H, +die.h), P);
      }
      shake(scene.ids.press, scene.reducedMotion() ? 0 : die.jolt * 2.2, t);
    },
  };
}
