import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { MiravoTemplateSchema } from "@miravo/shared";
import { discoverModels, loadAssetModel } from "./config-loader.ts";
import { createEngine } from "./engine.ts";

const modelsDir = resolve(import.meta.dir, "../../content/models");

for (const { name } of await discoverModels(modelsDir)) {
  test(`${name} works as a line station without engine errors or quarantine`, async () => {
    const engine = createEngine({
      factoryName: "builtin-station",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });
    const errors: string[] = [];
    engine.bus.on("engine:error", (event) => errors.push(event.error.message));
    const template = MiravoTemplateSchema.parse({
      kind: "MiravoTemplate",
      version: "1",
      name: "builtin-station",
      areas: [
        {
          name: "a",
          lines: [
            {
              name: "l",
              assets: [
                { model: name, id: "b-001" },
                { model: "belt-conveyor", id: "c-001" },
              ],
              flow: {
                source: "unlimited",
                stations: [
                  { asset: "b-001", ideal_cycle_s: 4, buffer_after: { capacity: 5, initial: 1 } },
                  { asset: "c-001", ideal_cycle_s: 4 },
                ],
              },
            },
          ],
        },
      ],
      settings: { seed: 42, random_faults: false },
    });
    for (const model of new Set([name, "belt-conveyor"]))
      engine.runtime.registerModel(await loadAssetModel(resolve(modelsDir, `${model}.asset.yaml`)));
    engine.runtime.lines.configure(template);
    engine.runtime.setTemplateRandomFaults(template.name, false);
    for (const area of template.areas)
      for (const line of area.lines)
        for (const asset of line.assets)
          engine.runtime.spawn(asset.model, 1, { assetName: asset.id, templateId: template.name });
    engine.runtime.lines.step(0, 0, []);
    for (let i = 0; i < 200; i++) engine.scheduler.tick();
    expect(errors).toEqual([]);
    expect(engine.getMetrics().core.engineErrorsCount).toBe(0);
    expect(engine.getMetrics().core.quarantinedAssetCount).toBe(0);
    expect(engine.runtime.getAsset("c-001")?.members.get("good_count")?.value).toBeGreaterThan(0);
  });
}
