import { EngineStateSnapshotSchema } from "../../packages/shared/src/index.ts";

import { calculateOEE } from "./formula.ts";

function readSignals(production: Readonly<Record<string, number | string | boolean>>) {
  const read = (name: string): number => {
    const value = production[name];
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error(`Missing numeric '${name}'. Configure the asset as a flow station.`);
    return value;
  };
  return {
    time_running_s: read("time_running_s"),
    scheduled_time_s: read("scheduled_time_s"),
    good_count: read("good_count"),
    scrap_count: read("scrap_count"),
    ideal_cycle_time: read("ideal_cycle_time"),
  };
}
const url = Bun.argv[2] ?? "http://127.0.0.1:8080";
const password = Bun.env.MIRAVO_ADMIN_PASSWORD;
const response = await fetch(`${url}/api/state`, {
  headers: password ? { Authorization: `Basic ${btoa(`admin:${password}`)}` } : {},
});
if (!response.ok)
  throw new Error(
    `State request failed (${response.status}). Set MIRAVO_ADMIN_PASSWORD unless the factory runs with --no-auth, and check the admin URL.`,
  );
const state = EngineStateSnapshotSchema.parse(await response.json());
for (const asset of state.assets) {
  if (!asset.production) continue;
  const signals = readSignals(asset.production);
  console.log(
    JSON.stringify({
      station: asset.id,
      run_id: asset.production.run_id,
      ...calculateOEE(signals),
    }),
  );
}
