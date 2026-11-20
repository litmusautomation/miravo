import { $, $$, setAttr } from "../dom";
import type { Lamp } from "../status";
import type { DriverScene } from "./driver";

interface Lamps {
  draw(lampTest: boolean): void;
}

export function createLamps(scene: DriverScene, lampOf: (assetId: string) => Lamp): Lamps {
  const { svg } = scene;
  const assets = $$(svg, "[data-alarm]").map((alarm) => {
    const id = alarm.dataset.alarm ?? "";
    return {
      id,
      alarm,
      andon: $$(svg, `[data-andon="${id}"]`),
      glow: $(svg, `[data-glow="${id}"]`),
      dot: $(svg, `[data-state-dot="${id}"]`),
    };
  });
  return {
    draw(lampTest) {
      for (const a of assets) {
        const c = lampOf(a.id);
        if (!lampTest)
          for (const lamp of a.andon) setAttr(lamp, "data-on", lamp.dataset.c === c ? "" : null);
        setAttr(a.alarm, "data-on", c === "r" ? "" : null);
        setAttr(a.glow, "data-c", lampTest ? null : c || null);
        setAttr(a.dot, "data-s", c || null);
      }
    },
  };
}
