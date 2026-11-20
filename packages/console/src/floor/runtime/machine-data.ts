import type { SmartFactoryIds } from "@/floor/layouts/smart-factory/assets";
import { $, $$, setAttr } from "./dom";
import type { FloorScene } from "./scene";

interface MachineData {
  draw(): void;
}

export function createMachineData(scene: FloorScene<SmartFactoryIds>): MachineData {
  const { svg, feed, ids } = scene;
  const cncWork = $(svg, '[data-work="cnc"]');

  return {
    draw() {
      feed.buffers().forEach((b, i) => {
        for (const s of $$(svg, `[data-slot^="b${i}:"]`))
          setAttr(s, "data-on", +(s.dataset.slot?.split(":")[1] ?? 0) < b.level ? "" : null);
      });
      setAttr(cncWork, "data-on", feed.station(ids.cnc)?.state === "running" ? "" : null);
    },
  };
}
