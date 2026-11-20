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

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/cleanroom-zone.asset.yaml",
);
const SEED = 42;
const TICK_MS = 1000;
const EARLY_WEAR_H = 7000;
const DEGRADED_H = 8500;
const ADVANCED_WEAR_H = 9500;
const CRITICAL_H = 9900;

interface Stack {
  readonly bus: ReturnType<typeof createEventBus>;
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly faultEngine: FaultEngine;
  readonly lifecycleEngine: LifecycleEngine;
  readonly id: string;
  readonly triggered: string[];
}

async function createStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides?: Record<string, number>,
): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(seed), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.spawn("cleanroom-zone", 1, { parameterOverrides });
  const [id] = graph.getNodes().keys();
  if (!id) throw new Error("No asset found");
  const triggered: string[] = [];
  bus.on("fault:triggered", (evt) => triggered.push(evt.fault));
  return { bus, graph, runtime, scheduler, faultEngine, lifecycleEngine, id, triggered };
}

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${v}`);
  return v;
}

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

function collect(s: Stack, members: readonly string[], ticks: number): Map<string, number[]> {
  const out = new Map(members.map((m) => [m, [] as number[]]));
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    for (const m of members) out.get(m)?.push(val(s, m));
  }
  return out;
}

function median(a: readonly number[]): number {
  const sorted = [...a].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function std(a: readonly number[]): number {
  const mean = a.reduce((sum, v) => sum + v, 0) / a.length;
  return Math.sqrt(a.reduce((sum, v) => sum + (v - mean) ** 2, 0) / a.length);
}

function trigger(s: Stack, faultName: string): void {
  const node = s.graph.getNode(s.id);
  const fault = s.runtime.getModel("cleanroom-zone")?.faults?.find((f) => f.name === faultName);
  if (!node || !fault) throw new Error(`Fault ${faultName} not found`);
  s.faultEngine.triggerFault(node, fault, s.bus);
}

function setStage(s: Stack, stage: string, hours: number): void {
  const node = s.graph.getNode(s.id);
  const model = s.runtime.getModel("cleanroom-zone");
  if (!node || !model) throw new Error("Asset not ready");
  s.lifecycleEngine.restoreAsset(node, model, hours, stage);
}

describe("Cleanroom: stopped AHU", () => {
  test("airflow and ACH reach zero, the cascade equalizes to 0 Pa, and particles climb", async () => {
    const s = await createStack();
    run(s, 600);
    const runningParticles = median(
      collect(s, ["particle_count_0_5um"], 300).get("particle_count_0_5um") ?? [],
    );
    s.runtime.setMemberValue(s.id, "run_command", false);
    run(s, 120);

    expect(val(s, "supply_airflow")).toBeLessThan(25);
    expect(val(s, "air_changes_per_hour")).toBe(0);
    expect(Math.abs(val(s, "differential_pressure"))).toBeLessThan(0.5);
    expect(val(s, "hepa_filter_dp")).toBe(0);

    run(s, 3600);
    expect(val(s, "particle_count_0_5um")).toBeGreaterThan(runningParticles * 1.4);
    expect(val(s, "room_temperature")).toBeGreaterThan(21.5);
  });
});

describe("Cleanroom: steady state at setpoints", () => {
  test("temperature, humidity, pressure, ACH and filter dp sit in tight GMP bands", async () => {
    const s = await createStack(3, 10);
    run(s, 720);
    const d = collect(
      s,
      [
        "room_temperature",
        "relative_humidity",
        "differential_pressure",
        "air_changes_per_hour",
        "supply_airflow",
        "hepa_filter_dp",
      ],
      4320,
    );

    const temp = d.get("room_temperature") ?? [];
    expect(Math.abs(median(temp) - 20)).toBeLessThan(0.5);
    expect(std(temp)).toBeLessThan(0.25);
    expect(Math.abs(median(d.get("relative_humidity") ?? []) - 45)).toBeLessThan(2);
    expect(Math.abs(median(d.get("differential_pressure") ?? []) - 15)).toBeLessThan(1.5);
    expect(Math.abs(median(d.get("air_changes_per_hour") ?? []) - 20)).toBeLessThan(0.5);
    expect(Math.abs(median(d.get("supply_airflow") ?? []) - 3000)).toBeLessThan(75);
    const hepa = median(d.get("hepa_filter_dp") ?? []);
    expect(hepa).toBeGreaterThan(235);
    expect(hepa).toBeLessThan(265);
  });

  test("setpoint and grade parameters move the controlled values", async () => {
    const s = await createStack(SEED, 10, {
      temp_setpoint_c: 22,
      rh_setpoint_pct: 35,
      pressure_setpoint_pa: 25,
      target_ach: 40,
      room_volume_m3: 300,
    });
    run(s, 720);
    const d = collect(
      s,
      [
        "room_temperature",
        "relative_humidity",
        "differential_pressure",
        "air_changes_per_hour",
        "supply_airflow",
      ],
      1440,
    );

    expect(Math.abs(median(d.get("room_temperature") ?? []) - 22)).toBeLessThan(0.5);
    expect(Math.abs(median(d.get("relative_humidity") ?? []) - 35)).toBeLessThan(2.5);
    expect(Math.abs(median(d.get("differential_pressure") ?? []) - 25)).toBeLessThan(2.5);
    expect(Math.abs(median(d.get("air_changes_per_hour") ?? []) - 40)).toBeLessThan(0.8);
    // ACH x volume: 40 x 300 = 12000 m3/h
    expect(Math.abs(median(d.get("supply_airflow") ?? []) - 12000)).toBeLessThan(250);
  });

  test("particle parameters set the grade's typical counts at design airflow", async () => {
    const s = await createStack(3, 60, {
      target_ach: 50,
      room_volume_m3: 120,
      pressure_setpoint_pa: 40,
      particle_rest_0_5um: 300,
      particle_op_0_5um: 5000,
      particle_rest_5um: 3,
      particle_op_5um: 60,
      particle_ingress_0_5um: 0,
      particle_ingress_5um: 0,
    });
    run(s, 60);
    const d = collect(s, ["shift_activity", "particle_count_0_5um", "particle_count_5um"], 1440);
    const act = d.get("shift_activity") ?? [];
    const c05 = (d.get("particle_count_0_5um") ?? []).filter((_, i) => (act[i] ?? 0) >= 0.9);
    const c5 = (d.get("particle_count_5um") ?? []).filter((_, i) => (act[i] ?? 0) >= 0.9);
    expect(c05.length).toBeGreaterThan(200);
    // Grade B in operation: thousands per m3 at 0.5 um, tens at 5 um (Annex 1 limits 352 000 and 2 930)
    expect(median(c05)).toBeGreaterThan(3500);
    expect(median(c05)).toBeLessThan(6000);
    expect(median(c5)).toBeGreaterThan(40);
    expect(median(c5)).toBeLessThan(80);
  });
});

describe("Cleanroom: door events and shift activity", () => {
  test("door opening collapses the cascade and spikes particles, then both recover", async () => {
    const s = await createStack();
    let baseline = 0;
    let opened = false;
    for (let i = 0; i < 3600 && !opened; i++) {
      s.scheduler.tick();
      if (val(s, "door_open") === 1) opened = true;
      else if (i === 10) baseline = val(s, "differential_pressure");
    }
    expect(opened).toBe(true);
    const particlesAtOpen = val(s, "particle_count_0_5um");
    const during = collect(s, ["differential_pressure", "particle_count_0_5um"], 25);

    // 70 % of the 15 Pa setpoint is vented while the door is open
    expect(Math.min(...(during.get("differential_pressure") ?? []))).toBeLessThan(baseline - 8);
    expect(Math.max(...(during.get("particle_count_0_5um") ?? []))).toBeGreaterThan(
      particlesAtOpen * 1.08,
    );

    run(s, 90);
    expect(val(s, "differential_pressure")).toBeGreaterThan(13);
  });

  test("shift activity drives particles and door events; nights are quiet", async () => {
    const s = await createStack(SEED, 60);
    const d = collect(s, ["shift_activity", "particle_count_0_5um", "door_open", "staffed"], 1440);
    const activity = d.get("shift_activity") ?? [];
    const particles = d.get("particle_count_0_5um") ?? [];
    const doors = d.get("door_open") ?? [];
    const staffed = d.get("staffed") ?? [];

    const shift = particles.filter((_, i) => (activity[i] ?? 0) >= 0.8);
    const idle = particles.filter((_, i) => (activity[i] ?? 1) <= 0.1);
    expect(shift.length).toBeGreaterThan(200);
    expect(idle.length).toBeGreaterThan(100);
    expect(median(shift)).toBeGreaterThan(median(idle) * 2);
    // At rest Grade C limit is 352 000 /m3 at 0.5 um; in operation 3 520 000
    expect(median(idle)).toBeLessThan(352000);
    expect(median(shift)).toBeLessThan(3520000);

    expect(doors.filter((v, i) => v === 1 && staffed[i] === 0)).toHaveLength(0);
    const staffedTicks = staffed.filter((v) => v === 1).length;
    const openTicks = doors.filter((v) => v === 1).length;
    expect(openTicks / staffedTicks).toBeGreaterThan(0.02);
    expect(openTicks / staffedTicks).toBeLessThan(0.15);
  });
});

describe("Cleanroom: fault signatures", () => {
  test("hepa_filter_loading: filter dp rises 1.6x, airflow and ACH fall, cascade weakens", async () => {
    const s = await createStack(7);
    run(s, 600);
    const before = collect(
      s,
      ["hepa_filter_dp", "supply_airflow", "air_changes_per_hour", "differential_pressure"],
      60,
    );
    expect(s.graph.getNode(s.id)?.activeFaults.size).toBe(0);

    trigger(s, "hepa_filter_loading");
    run(s, 2400);
    const during = collect(
      s,
      ["hepa_filter_dp", "supply_airflow", "air_changes_per_hour", "differential_pressure"],
      60,
    );

    expect(median(during.get("hepa_filter_dp") ?? [])).toBeGreaterThan(
      median(before.get("hepa_filter_dp") ?? []) * 1.35,
    );
    expect(median(during.get("supply_airflow") ?? [])).toBeCloseTo(3000 * 0.85, -2);
    expect(median(during.get("air_changes_per_hour") ?? [])).toBeLessThan(18);
    // 4x amplification: a 15 % airflow loss removes ~60 % of the cascade
    expect(median(during.get("differential_pressure") ?? [])).toBeLessThan(9);
  });

  test("pressure_cascade_loss: dP goes negative, then recovers when the fault clears", async () => {
    const s = await createStack(7);
    run(s, 600);
    expect(val(s, "differential_pressure")).toBeGreaterThan(13);

    trigger(s, "pressure_cascade_loss");
    run(s, 300);
    const during = collect(s, ["differential_pressure"], 60).get("differential_pressure") ?? [];
    expect(median(during)).toBeLessThan(-2);

    run(s, 1200);
    expect(val(s, "differential_pressure")).toBeGreaterThan(13);
  });

  test("humidifier_failure: output drops to zero and RH drifts down over tens of minutes", async () => {
    const s = await createStack(7);
    run(s, 600);
    const rhBefore = median(collect(s, ["relative_humidity"], 60).get("relative_humidity") ?? []);

    trigger(s, "humidifier_failure");
    run(s, 300);
    const rhEarly = val(s, "relative_humidity");
    run(s, 1500);
    const during = collect(s, ["relative_humidity", "humidifier_output"], 60);

    expect(median(during.get("humidifier_output") ?? [])).toBe(0);
    expect(rhEarly).toBeLessThan(rhBefore - 1);
    expect(median(during.get("relative_humidity") ?? [])).toBeLessThan(rhBefore - 12);
    expect(median(during.get("relative_humidity") ?? [])).toBeGreaterThan(20);
  });

  test("door_left_open: the door stays open, dP stays collapsed, particles climb", async () => {
    const s = await createStack(7);
    run(s, 600);
    const before = val(s, "particle_count_0_5um");
    expect(val(s, "door_open")).toBe(0);

    trigger(s, "door_left_open");
    run(s, 30);
    const during = collect(s, ["door_open", "differential_pressure", "particle_count_0_5um"], 170);

    expect(Math.min(...(during.get("door_open") ?? []))).toBe(1);
    expect(Math.max(...(during.get("differential_pressure") ?? []))).toBeLessThan(8);
    expect(Math.max(...(during.get("particle_count_0_5um") ?? []))).toBeGreaterThan(
      before + 250000,
    );
  });
});

describe("Cleanroom: lifecycle and autonomous faults", () => {
  test("HEPA filter dp climbs monotonically with lifecycle wear", async () => {
    const dp: number[] = [];
    for (const [stage, hours] of [
      ["healthy", 100],
      ["early_wear", EARLY_WEAR_H],
      ["degraded", DEGRADED_H],
      ["advanced_wear", ADVANCED_WEAR_H],
      ["critical", CRITICAL_H],
    ] as const) {
      const s = await createStack();
      setStage(s, stage, hours);
      run(s, 300);
      dp.push(median(collect(s, ["hepa_filter_dp"], 120).get("hepa_filter_dp") ?? []));
    }

    expect(dp[0]).toBeGreaterThan(235);
    expect(dp[0]).toBeLessThan(265);
    // critical: 2.2x wear multiplier, partly offset by 0.88x airflow
    expect((dp[4] ?? 0) / (dp[0] ?? 1)).toBeGreaterThan(1.8);
    for (let i = 1; i < dp.length; i++) expect(dp[i]).toBeGreaterThan((dp[i - 1] ?? 0) * 1.1);
  });

  test("stage-gated faults fire in their stage and stay silent while healthy", async () => {
    const armed = [
      ["hepa_filter_loading", "early_wear", EARLY_WEAR_H],
      ["pressure_cascade_loss", "degraded", DEGRADED_H],
      ["humidifier_failure", "degraded", DEGRADED_H],
    ] as const;

    for (const [fault, stage, hours] of armed) {
      const worn = await createStack(SEED, 60);
      setStage(worn, stage, hours);
      run(worn, 480);
      expect(worn.triggered).toContain(fault);
    }

    const healthy = await createStack(SEED, 60);
    run(healthy, 480);
    const ungated = ["door_left_open", "supply_fan_degraded", "humidifier_trip", "cooling_loss"];
    expect(healthy.triggered.filter((f) => !ungated.includes(f))).toEqual([]);
  });
});

const GRADE_B = {
  target_ach: 50,
  room_volume_m3: 120,
  pressure_setpoint_pa: 40,
  dp_alarm_min_pa: 30,
  particle_limit_rest_0_5um: 3520,
  particle_limit_op_0_5um: 352000,
  particle_limit_rest_5um: 29,
  particle_limit_op_5um: 2930,
  particle_rest_0_5um: 300,
  particle_op_0_5um: 5000,
  particle_ingress_0_5um: 300000,
  particle_rest_5um: 3,
  particle_op_5um: 60,
  particle_ingress_5um: 4000,
};
const COUNTERS = [
  "excursion_count",
  "dp_excursion_count",
  "temp_excursion_count",
  "rh_excursion_count",
  "particle_excursion_count",
] as const;

function counts(s: Stack): Record<(typeof COUNTERS)[number], number> {
  return Object.fromEntries(COUNTERS.map((c) => [c, val(s, c)])) as Record<
    (typeof COUNTERS)[number],
    number
  >;
}

describe("Cleanroom: environmental excursions", () => {
  test("a healthy room in operation raises no alarm and counts no excursion", async () => {
    const s = await createStack(7, 1, GRADE_B);
    run(s, 3000);
    expect(val(s, "dp_alarm") + val(s, "temp_alarm") + val(s, "rh_alarm")).toBe(0);
    expect(val(s, "particle_action")).toBe(0);
    expect(val(s, "excursion_count")).toBe(0);
  });

  test("door_left_open: dp alarm after about 2 min, one excursion, clears after recovery", async () => {
    const s = await createStack(7, 1, GRADE_B);
    run(s, 600);
    trigger(s, "door_left_open");
    run(s, 60);
    expect(val(s, "dp_alarm")).toBe(0);
    run(s, 120);
    expect(val(s, "dp_alarm")).toBe(1);
    expect(val(s, "excursion_active")).toBe(1);
    expect(counts(s)).toMatchObject({ excursion_count: 1, dp_excursion_count: 1 });

    run(s, 900);
    expect(val(s, "dp_alarm")).toBe(0);
    expect(val(s, "excursion_active")).toBe(0);
    expect(counts(s)).toMatchObject({ excursion_count: 1, dp_excursion_count: 1 });
  });

  test("supply_fan_degraded: dp alarm and particle action are one excursion, two typed counts", async () => {
    const s = await createStack(7, 1, GRADE_B);
    run(s, 600);
    trigger(s, "supply_fan_degraded");
    run(s, 900);

    expect(val(s, "dp_alarm")).toBe(1);
    expect(val(s, "particle_alert")).toBe(1);
    expect(val(s, "particle_action")).toBe(1);
    // 5 um count above the 2 930 /m3 in-operation action limit
    expect(val(s, "particle_count_5um")).toBeGreaterThan(2930);
    expect(counts(s)).toMatchObject({
      excursion_count: 1,
      dp_excursion_count: 1,
      particle_excursion_count: 1,
    });
  });

  test("cooling_loss and humidifier_failure raise the temperature and humidity alarms", async () => {
    const hot = await createStack(7, 1, GRADE_B);
    run(hot, 600);
    trigger(hot, "cooling_loss");
    run(hot, 2400);
    expect(val(hot, "temp_alarm")).toBe(1);
    expect(counts(hot)).toMatchObject({ excursion_count: 1, temp_excursion_count: 1 });

    const dry = await createStack(7, 1, GRADE_B);
    run(dry, 600);
    trigger(dry, "humidifier_failure");
    run(dry, 1800);
    expect(val(dry, "rh_alarm")).toBe(1);
    expect(counts(dry)).toMatchObject({ excursion_count: 1, rh_excursion_count: 1 });
  });

  test("the at-rest particle limit applies 20 min after the room is unstaffed", async () => {
    const s = await createStack(7, 60, GRADE_B);
    run(s, 960 + 5);
    expect(val(s, "staffed")).toBe(0);
    expect(val(s, "particle_limit_0_5um")).toBe(352000);
    run(s, 25);
    expect(val(s, "particle_limit_0_5um")).toBe(3520);
    expect(val(s, "particle_limit_5um")).toBe(29);
  });
});

describe("Cleanroom: determinism", () => {
  test("same seed gives identical series; a different seed diverges", async () => {
    const trace = async (seed: number): Promise<number[]> => {
      const s = await createStack(seed, 10);
      return (
        collect(s, ["differential_pressure", "particle_count_0_5um"], 400).get(
          "particle_count_0_5um",
        ) ?? []
      );
    };

    const a = await trace(11);
    expect(await trace(11)).toEqual(a);
    expect(await trace(12)).not.toEqual(a);
  });
});
