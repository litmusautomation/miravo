import { $$, setAttr } from "./dom";
import { assetOf } from "./drivers/driver";
import type { FloorScene } from "./scene";

interface MachineData {
  draw(): void;
}

export function createMachineData(scene: FloorScene): MachineData {
  const { svg, feed } = scene;
  const cncs = $$(svg, '[data-work="cnc"]').map((el) => ({
    el,
    id: assetOf(el),
  }));

  return {
    draw() {
      feed.buffers().forEach((b, i) => {
        for (const s of $$(svg, `[data-slot^="b${i}:"]`))
          setAttr(s, "data-on", +(s.dataset.slot?.split(":")[1] ?? 0) < b.level ? "" : null);
      });
      for (const { el, id } of cncs)
        setAttr(el, "data-on", feed.station(id)?.state === "running" ? "" : null);
    },
  };
}
