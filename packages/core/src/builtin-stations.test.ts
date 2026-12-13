import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { MiravoTemplateSchema } from "@miravo/shared";
import { discoverModels, loadAssetModel } from "./config-loader.ts";
import { createEngine } from "./engine.ts";

const modelsDir = resolve(import.meta.dir, "../../content/models");

async function bootLine(name: string) {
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
  return { engine, errors };
}

test("belt slip reduces feedback without slowing a default custom line station", async () => {
  const { engine } = await bootLine("belt-conveyor");
  const read = (key: string) => engine.runtime.getAsset("b-001")?.members.get(key)?.value;
  for (let i = 0; i < 20; i++) engine.scheduler.tick();
  const before = Number(read("good_count"));
  const speed = Number(read("speed_feedback"));
  engine.runtime.triggerFault("b-001", "belt_slip");
  for (let i = 0; i < 40; i++) engine.scheduler.tick();
  expect(read("speed_feedback")).toBeLessThan(speed * 0.9);
  expect(read("good_count")).toBe(before + 10);
});

for (const { name } of await discoverModels(modelsDir)) {
  test(`${name} works as a line station without engine errors or quarantine`, async () => {
    const { engine, errors } = await bootLine(name);
    for (let i = 0; i < 200; i++) engine.scheduler.tick();
    expect(errors).toEqual([]);
    expect(engine.getMetrics().core.engineErrorsCount).toBe(0);
    expect(engine.getMetrics().core.quarantinedAssetCount).toBe(0);
    expect(engine.runtime.getAsset("c-001")?.members.get("good_count")?.value).toBeGreaterThan(0);
  });
}
