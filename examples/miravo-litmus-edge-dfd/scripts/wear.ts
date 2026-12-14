import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Engine } from "../../../packages/core/src/engine";
import { boot } from "./campaign";
import { start } from "./campaign-trace";
import {
  asset,
  end,
  type Frame,
  History,
  loadForecast,
  onset,
  type Reading,
  replay,
  service,
} from "./wear-score";

const seeds = [821937, 403217, 690481];
const fault = "bearing_wear";

function readCnc(engine: Engine, second: number, id: keyof Frame): Reading {
  const members = engine.graph.getNode(id)?.members;
  function current(key: string, changeOnly = false) {
    const sample = members?.get(key);
    if (
      sample?.quality !== "good" ||
      sample.timestamp > second ||
      (!changeOnly && second - sample.timestamp >= 3)
    )
      return null;
    return sample.value;
  }
  function numeric(key: string, changeOnly = false) {
    const value = current(key, changeOnly);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  const run = current("run_id", true);
  if (typeof run !== "string" || !run)
    throw new Error(`Restore ${id}.run_id before collecting evidence.`);
  const state = current("state_label", true);
  return {
    run_id: run,
    state_label: typeof state === "string" ? state : null,
    product_id: numeric("product_id", true),
    spindle_load: numeric("spindle_load"),
    vibration_x: numeric("vibration_x"),
    vibration_y: numeric("vibration_y"),
    vibration_z: numeric("vibration_z"),
    bearing_temp: numeric("bearing_temp"),
    tool_wear_pct: numeric("tool_wear_pct"),
  };
}

export function observe(engine: Engine, second: number): Frame {
  return {
    "cnc-op10": readCnc(engine, second, "cnc-op10"),
    [asset]: readCnc(engine, second, asset),
  };
}

async function run(
  dir: string,
  seed: number,
  wear: boolean,
  forecast: Awaited<ReturnType<typeof loadForecast>>,
) {
  const { engine, tick, inject, digest } = await boot(seed);
  const predict = replay(forecast.script);
  const history = new History();
  const baseline = new Bun.CryptoHasher("sha256");
  const observations = new Bun.CryptoHasher("sha256");
  const name = `${seed}-${wear ? "wear" : "control"}`;
  const raw = Bun.file(join(dir, `${name}.jsonl`)).writer();
  const predictions = Bun.file(join(dir, `${name}-forecast.jsonl`)).writer();
  let runId = "";
  let second = 0;
  const events: { second: number; event: string; fault?: string }[] = [];
  for (const event of ["fault:triggered", "fault:cleared"] as const) {
    engine.bus.on(event, (e) => {
      if (e.assetId === asset) events.push({ second, event, fault: e.fault });
    });
  }
  engine.bus.on("asset:maintenance", (e) => {
    if (e.assetId === asset) events.push({ second, event: "maintenance" });
  });
  try {
    for (second = 1; second < end; second++) {
      if (wear && second === onset) inject(asset, fault);
      if (wear && second === service && !engine.runtime.maintainAsset(asset, { reason: "manual" }))
        throw new Error(`Check service support on ${asset}.`);
      tick();
      const active = engine.graph.getNode(asset)?.activeFaults.has(fault);
      if (active !== (wear && second >= onset && second < service))
        throw new Error(`Inspect ${name} at second ${second}: unexpected bearing fault state.`);
      const frame = observe(engine, second);
      runId ||= frame[asset].run_id;
      if (runId !== frame[asset].run_id) throw new Error(`Discard mixed runs in ${name}.`);
      if (second < onset)
        baseline.update(
          JSON.stringify(frame, (key, value) => (key === "run_id" ? undefined : value)),
        );
      const line = `${JSON.stringify({ second, ...frame })}\n`;
      observations.update(line);
      raw.write(line);
      const out = predict(second, frame);
      if (out.timestamp) predictions.write(`${JSON.stringify({ second, ...out })}\n`);
      history.observe(second, frame[asset], out);
    }
  } finally {
    engine.scheduler.stop();
    await Promise.all([raw.end(), predictions.end()]);
  }
  return {
    name,
    seed,
    wear,
    runId,
    configSha256: digest,
    baselineSha256: baseline.digest("hex"),
    observationsSha256: observations.digest("hex"),
    events,
    ...history.report(wear),
  };
}

async function qualify(dir: string) {
  const forecast = await loadForecast();
  const commit = (await Bun.$`git rev-parse HEAD`.cwd(import.meta.dir).text()).trim();
  await mkdir(dir, { mode: 0o700 });
  const runs: Awaited<ReturnType<typeof run>>[] = [];
  for (const seed of seeds) {
    const control = await run(dir, seed, false, forecast);
    const wear = await run(dir, seed, true, forecast);
    if (
      control.baselineSha256 !== wear.baselineSha256 ||
      control.configSha256 !== wear.configSha256 ||
      control.runId === wear.runId
    )
      throw new Error(
        `Check seed ${seed}: expected independent runs with matching pre-fault measurements.`,
      );
    runs.push(control, wear);
  }
  function summary(method: "forecast" | "threshold") {
    const scores = runs.map((r) => r[method]);
    return {
      faultsScored: scores.filter((s) => s.miss !== null).length,
      misses: scores.filter((s) => s.miss).length,
      controlsScored: scores.filter((s) => s.falseAlert !== null).length,
      falseAlerts: scores.filter((s) => s.falseAlert).length,
      leadSeconds: scores.flatMap((s) => (s.leadSeconds === null ? [] : [s.leadSeconds])),
    };
  }
  const report = {
    version: 2,
    site: "acme-detroit",
    asset,
    commit,
    bun: Bun.version,
    forecastSha256: forecast.sha256,
    clock: "accelerated",
    start,
    firstSecond: 1,
    onset,
    service,
    endExclusive: end,
    assumptions: [
      "Offline simulation only. Six fresh Detroit engines, three held-out seeds, default schedule and OP20 age. No live Edge, transport delays or model fitting.",
      "Each second is a UTC offset from start. Synchronous graph poll: run/state/product change only; other inputs expire at 3 s. Null means missing, bad or stale. Observation key: run_id + CNC + second. One simultaneous frame per second in export order OP10 then OP20, sharing the 30 s publication timer. Only OP20 is scored.",
      "Only wear runs inject bearing_wear before onset tick and maintain OP20 before service tick. Synthetic 50 s vibration and 120 s temperature ramps, not natural failure histories. Service clears the fault, not tool wear; no repair duration modeled.",
      "Score one alert per [onset,service) window on running DET-A at 10–28% spindle load with complete measurements. Before/after are diagnostics. No matches means unscored. Controls measure false alerts; absent warnings including insufficient history count as misses on eligible wear runs.",
      "Forecast proxy: first positive exported vibration slope (mm/s per hour) published at matched load. Processor sees all OP20 ticks; its running history mixes loads. Compare first independent 1 Hz sqrt(mean(x²,y²,z²)) >= 2.8 mm/s. Different publication rates.",
      "Lead is seconds to scheduled service, not failure. Phase means use matched samples only. Check post-service vibration and first retained history minutes; maintenance alone need not reset Analytics. No calibrated lifetime estimate or generalization from three pairs.",
    ],
    forecast: summary("forecast"),
    threshold: summary("threshold"),
    runs,
  };
  await Bun.write(join(dir, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ forecast: report.forecast, threshold: report.threshold }));
}

if (import.meta.main) {
  const [flag, dir, ...extra] = Bun.argv.slice(2);
  if (flag !== "--out" || !dir || extra.length)
    throw new Error("Usage: bun scripts/wear.ts --out NEW_DIRECTORY");
  await qualify(dir);
}
