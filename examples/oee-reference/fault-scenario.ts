import { createEngine } from "../../packages/core/src/index.ts";
import {
  AssetModelSchema,
  calculateOEE,
  MiravoTemplateSchema,
} from "../../packages/shared/src/index.ts";

function run(withFault: boolean) {
  const e = createEngine({
    factoryName: "oee-reference",
    seed: 17,
    persistence: { enabled: false },
  });
  e.runtime.registerModel(
    AssetModelSchema.parse({
      schema_version: "2",
      model: { name: "station" },
      members: {
        run_command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
      },
      faults: [
        { name: "stop", trigger: { rate_per_hour: 0 }, effects: {}, production_effect: "stop" },
      ],
    }),
  );
  const ids = ["a", "b", "c"];
  e.runtime.lines.configure(
    MiravoTemplateSchema.parse({
      kind: "MiravoTemplate",
      version: "1",
      name: "reference",
      areas: [
        {
          name: "area",
          lines: [
            {
              name: "line",
              assets: ids.map((id) => ({ model: "station", id })),
              flow: {
                source: "unlimited",
                stations: ids.map((asset) => ({
                  asset,
                  ideal_cycle_s: 10,
                  buffer_after: { capacity: 2, initial: 1 },
                })),
              },
            },
          ],
        },
      ],
    }),
  );
  for (const id of ids) e.runtime.spawn("station", 1, { assetName: id });
  e.runtime.lines.step(0, 0, []);
  for (let t = 0; t < 7200; t++) {
    if (withFault && t === 20) e.runtime.triggerFault("b", "stop");
    if (withFault && t === 50) e.runtime.clearFault("b", "stop");
    e.scheduler.tick();
    if (withFault && t === 49) console.log(e.runtime.lines.summary());
  }
  const production = e.getState().assets.find((a) => a.id === "c")?.production;
  if (!production) throw new Error("Missing sink signals. Configure the sink as a flow station.");
  const signals = {
    time_running_s: Number(production.time_running_s),
    scheduled_time_s: Number(production.scheduled_time_s),
    good_count: Number(production.good_count),
    scrap_count: Number(production.scrap_count),
    ideal_cycle_time: Number(production.ideal_cycle_time),
  };
  return { ...signals, ...calculateOEE(signals) };
}
const baseline = run(false);
const fault = run(true);
console.log({ baseline, fault, deficit: baseline.good_count - fault.good_count });
