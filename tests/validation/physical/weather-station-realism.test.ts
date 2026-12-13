import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";

/**
 * Physical realism validation for the weather-station model.
 *
 * Loads the built-in station through the engine pipeline and asserts the diurnal and seasonal
 * profiles against the simulated clock, the psychrometric relations (dew point and wet bulb),
 * solar irradiance against the day and cloud, the rain fraction, wind and pressure bands.
 *
 * Run: bun test tests/validation/physical/weather-station-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/weather-station.asset.yaml",
);

const SEED = 42;
const TICK_MS = 1000;
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;
const YEAR = 31536000;

interface Stack {
  readonly graph: AssetGraph;
  readonly scheduler: Scheduler;
  readonly id: string;
}

async function createStack(
  timeMultiplier: number,
  parameterOverrides: Readonly<Record<string, number>> = {},
): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(SEED), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.spawn("weather-station", 1, { assetName: "wx-001", parameterOverrides });
  return { graph, scheduler, id: "wx-001" };
}

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${String(v)}`);
  return v;
}

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

function sample(s: Stack, members: readonly string[], ticks: number): Map<string, number[]> {
  const out = new Map(members.map((m) => [m, [] as number[]]));
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    for (const m of members) out.get(m)?.push(val(s, m));
  }
  return out;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

describe("Weather station: diurnal and seasonal profiles", () => {
  test("dry bulb is coldest near 03:00, warmest near 15:00, and swings about 12 K a day", async () => {
    const s = await createStack(MINUTE);
    const day = sample(s, ["dry_bulb_temp"], DAY / MINUTE).get("dry_bulb_temp") ?? [];
    let maxAt = 0;
    let minAt = 0;
    for (let i = 0; i < day.length; i++) {
      if ((day[i] ?? 0) > (day[maxAt] ?? 0)) maxAt = i;
      if ((day[i] ?? 0) < (day[minAt] ?? 0)) minAt = i;
    }
    const maxHour = (maxAt * MINUTE) / HOUR;
    const minHour = (minAt * MINUTE) / HOUR;
    expect(maxHour).toBeGreaterThan(13);
    expect(maxHour).toBeLessThan(17);
    expect(minHour).toBeGreaterThan(1);
    expect(minHour).toBeLessThan(5);
    const swing = (day[maxAt] ?? 0) - (day[minAt] ?? 0);
    // Daily half-swing 6 K: full swing 12 K, with about 1 K of weather noise on top.
    expect(swing).toBeGreaterThan(10);
    expect(swing).toBeLessThan(14);
  });

  test("the seasonal cycle adds about 10 K at the quarter year and takes 10 K away at three quarters", async () => {
    // One-kilosecond ticks: a quarter year is about 7900 ticks.
    const s = await createStack(1000);
    const quarter = Math.round(YEAR / 4 / 1000);
    const threeQuarter = Math.round((3 * YEAR) / 4 / 1000);
    run(s, quarter - 44);
    const springDay = mean(sample(s, ["dry_bulb_temp"], 88).get("dry_bulb_temp") ?? []);
    run(s, threeQuarter - quarter - 88 - 44);
    const winterDay = mean(sample(s, ["dry_bulb_temp"], 88).get("dry_bulb_temp") ?? []);
    expect(springDay).toBeGreaterThan(20);
    expect(springDay).toBeLessThan(24);
    expect(winterDay).toBeGreaterThan(0);
    expect(winterDay).toBeLessThan(4);
  });
});

describe("Weather station: humidity and psychrometrics", () => {
  test("dew point and wet bulb sit in their physical order and match the rule of thumb", async () => {
    const s = await createStack(MINUTE);
    const members = ["dry_bulb_temp", "dew_point_c", "wet_bulb_c", "relative_humidity"];
    const data = sample(s, members, DAY / MINUTE);
    const dry = data.get("dry_bulb_temp") ?? [];
    const dew = data.get("dew_point_c") ?? [];
    const wet = data.get("wet_bulb_c") ?? [];
    const rh = data.get("relative_humidity") ?? [];
    // Each reading carries its own transmitter noise (about 0.2 K), so the order holds within 0.5 K.
    const rule: number[] = [];
    for (let i = 0; i < dry.length; i++) {
      const d = dry[i] ?? 0;
      const w = wet[i] ?? 0;
      const p = dew[i] ?? 0;
      expect(p).toBeLessThanOrEqual(d + 0.5);
      expect(w).toBeLessThanOrEqual(d + 0.5);
      expect(w).toBeGreaterThanOrEqual(p - 0.5);
      rule.push(Math.abs(p - (d - (100 - (rh[i] ?? 0)) / 5)));
    }
    expect(mean(rule)).toBeLessThan(0.3);
    expect(Math.min(...rh)).toBeGreaterThanOrEqual(20);
    expect(Math.max(...rh)).toBeLessThanOrEqual(100);
    expect(mean(rh)).toBeGreaterThan(60);
    expect(mean(rh)).toBeLessThan(80);
  });
});

describe("Weather station: sun, rain and air", () => {
  test("no sun at night, a noon peak below the 850 W/m2 clear-sky maximum", async () => {
    const s = await createStack(MINUTE);
    const irr =
      sample(s, ["solar_irradiance_w_m2"], DAY / MINUTE).get("solar_irradiance_w_m2") ?? [];
    const at = (hour: number): number => irr[Math.round((hour * HOUR) / MINUTE)] ?? 0;
    for (const h of [0, 1, 2, 3, 4, 5, 21, 22, 23]) expect(Math.abs(at(h))).toBeLessThan(25);
    const peak = Math.max(...irr);
    expect(peak).toBeGreaterThan(250);
    expect(peak).toBeLessThan(950);
    expect(at(12)).toBeGreaterThan(150);
  });

  test("rain falls about one hour in ten over a month, at 0.2-15 mm/h, and accumulates", async () => {
    // Ten-minute ticks: an event lasts four of them.
    const s = await createStack(10 * MINUTE);
    const rain = sample(s, ["rain_active"], (30 * DAY) / (10 * MINUTE)).get("rain_active") ?? [];
    const fraction = mean(rain);
    expect(fraction).toBeGreaterThan(0.05);
    expect(fraction).toBeLessThan(0.2);
    expect(val(s, "rain_total_mm")).toBeGreaterThan(0);
    const intensity = val(s, "rain_intensity_mm_h");
    expect(intensity).toBeGreaterThanOrEqual(0.2);
    expect(intensity).toBeLessThanOrEqual(15);
  });

  test("wind and direction stay in range; pressure varies by a few mbar over a week", async () => {
    const s = await createStack(MINUTE);
    const data = sample(
      s,
      ["wind_speed_ms", "wind_direction_deg", "barometric_pressure_mbar"],
      DAY / MINUTE,
    );
    const wind = data.get("wind_speed_ms") ?? [];
    const dir = data.get("wind_direction_deg") ?? [];
    expect(mean(wind)).toBeGreaterThan(2.5);
    expect(mean(wind)).toBeLessThan(4.5);
    expect(Math.min(...wind)).toBeGreaterThanOrEqual(0);
    expect(Math.min(...dir)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...dir)).toBeLessThanOrEqual(360);

    const week = await createStack(10 * MINUTE);
    const pressure =
      sample(week, ["barometric_pressure_mbar"], (7 * DAY) / (10 * MINUTE)).get(
        "barometric_pressure_mbar",
      ) ?? [];
    expect(Math.min(...pressure)).toBeGreaterThan(1005);
    expect(Math.max(...pressure)).toBeLessThan(1021);
  });
});

describe("Weather station: parameter overrides", () => {
  test("a cold, windy climate boots at its own mean temperature and wind, not at 12 degC and 3.5 m/s", async () => {
    const s = await createStack(1, { mean_temp_c: -20, mean_wind_ms: 12, daily_swing_c: 0 });
    run(s, 2);
    expect(val(s, "dry_bulb_temp")).toBeGreaterThan(-23);
    expect(val(s, "dry_bulb_temp")).toBeLessThan(-17);
    expect(val(s, "wind_speed_ms")).toBeGreaterThan(8);
    expect(val(s, "wind_speed_ms")).toBeLessThan(16);
  });

  test("the extremes of the parameter ranges read in full", async () => {
    const hot = await createStack(MINUTE, {
      mean_temp_c: 40,
      seasonal_swing_c: 25,
      daily_swing_c: 20,
    });
    run(hot, 12 * 60);
    expect(val(hot, "dry_bulb_temp")).toBeGreaterThan(55);
    const lowPressure = await createStack(MINUTE, { mean_pressure_mbar: 900 });
    const pressures = sample(lowPressure, ["barometric_pressure_mbar"], 2000).get(
      "barometric_pressure_mbar",
    );
    expect(Math.min(...(pressures ?? []))).toBeLessThan(900);
  });
});
