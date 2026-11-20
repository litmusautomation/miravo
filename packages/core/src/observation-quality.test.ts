import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { AssetModel } from "@miravo/shared";
import { loadAssetModel } from "./config-loader.ts";
import { createBareSchedulerStack } from "./test-fixtures.ts";

const modelsDir = resolve(import.meta.dir, "..", "..", "content", "models");

function sensorModel(
  faultQuality: "bad" | "uncertain",
  durationS: number,
  ratePerHour = 1e9,
): AssetModel {
  return {
    schema_version: "2",
    model: { name: "sensor" },
    members: {
      temp: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "degC",
        eu_range: [0, 100],
        generator: { type: "step", values: [50, 50], interval: 60 },
      },
    },
    faults: [
      {
        name: "sensor_failure",
        trigger: { rate_per_hour: ratePerHour },
        effects: { temp: { multiplier: 0, quality: faultQuality, duration_s: durationS } },
      },
    ],
  };
}

describe("fault-driven quality", () => {
  test.each(["bad", "uncertain"] as const)(
    "active fault imposes %s quality on the member and emits it in the delta",
    (quality) => {
      const { runtime, graph, scheduler, bus } = createBareSchedulerStack();
      runtime.registerModel(sensorModel(quality, 3));
      const [asset] = runtime.spawn("sensor", 1);
      const id = asset?.id ?? "";
      const deltas: { value: unknown; quality: string }[] = [];
      bus.on("tick:complete", (evt) => {
        for (const change of evt.delta?.memberChanged ?? []) {
          if (change.memberName === "temp") {
            deltas.push({ value: change.value, quality: change.quality });
          }
        }
      });

      scheduler.tick();
      expect(graph.getNode(id)?.members.get("temp")).toMatchObject({ value: 50, quality: "good" });

      scheduler.tick();
      expect(graph.getNode(id)?.members.get("temp")).toMatchObject({ value: 0, quality });
      expect(deltas.at(-1)).toEqual({ value: 0, quality });
    },
  );

  test("quality returns to good once the fault clears", () => {
    const { runtime, graph, scheduler, faults, bus } = createBareSchedulerStack();
    const model = sensorModel("bad", 2, 0);
    runtime.registerModel(model);
    const [asset] = runtime.spawn("sensor", 1);
    const id = asset?.id ?? "";
    const node = graph.getNode(id);
    const fault = model.faults?.[0];
    if (!node || !fault) throw new Error("setup failed");

    scheduler.tick();
    faults.triggerFault(node, fault, bus);
    const qualities: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      scheduler.tick();
      qualities.push(graph.getNode(id)?.members.get("temp")?.quality);
    }

    expect(qualities).toEqual(["bad", "bad", "good", "good"]);
  });
});

describe("built-in models emit instrument-grade values", () => {
  test("storage-tank level_percent and liquid_temperature sit on their ADC grids", async () => {
    const { runtime, graph, scheduler } = createBareSchedulerStack();
    runtime.registerModel(await loadAssetModel(resolve(modelsDir, "storage-tank.asset.yaml")));
    const [asset] = runtime.spawn("storage-tank", 1);
    const id = asset?.id ?? "";

    const levelStep = 100 / (2 ** 16 - 1);
    const tempStep = 40 / (2 ** 14 - 1);
    let previousLevel: number | undefined;
    let releases = 0;
    for (let i = 0; i < 300; i++) {
      scheduler.tick();
      const members = graph.getNode(id)?.members;
      const level = members?.get("level_percent")?.value;
      const temp = members?.get("liquid_temperature")?.value;
      if (typeof level !== "number" || typeof temp !== "number") throw new Error("missing member");
      if (previousLevel !== undefined && level !== previousLevel) {
        expect(Math.abs(level - previousLevel)).toBeGreaterThan(0.2);
        releases++;
      }
      previousLevel = level;

      expect(Math.abs(level / levelStep - Math.round(level / levelStep))).toBeLessThan(1e-4);
      expect(Math.abs((temp - 5) / tempStep - Math.round((temp - 5) / tempStep))).toBeLessThan(
        1e-4,
      );
    }

    expect(releases).toBeLessThan(200);
  });
});
