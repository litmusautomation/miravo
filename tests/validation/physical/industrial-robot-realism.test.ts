import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import type { AssetModel } from "../../../packages/shared/src/types.ts";

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/industrial-robot.asset.yaml",
);
const HOUR = 3600;
const AMR_PARAMS = {
  mobile: 1,
  payload_kg: 100,
  reach_m: 40,
  rated_power_kw: 0.8,
  nominal_cycle_s: 200,
} as const;

const AIR_HEADER: AssetModel = {
  schema_version: "2",
  model: { name: "air-header" },
  members: {
    header_pressure: {
      kind: "variable",
      data_type: "Double",
      access: "readwrite",
      unit: "bar",
      default: 8,
    },
  },
};

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly id: string;
}

async function createRobot(
  options: {
    seed?: number;
    parameterOverrides?: Record<string, number>;
    boundToHeader?: boolean;
  } = {},
): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(
    bus,
    graph,
    createSeededRNG(options.seed ?? 42),
    lifecycle,
    faults,
  );
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  runtime.registerModel(model);
  runtime.registerModel(AIR_HEADER);
  runtime.spawn("air-header", 1, { assetName: "air-001" });
  runtime.spawn("industrial-robot", 1, {
    assetName: "robot-001",
    ...(options.parameterOverrides ? { parameterOverrides: options.parameterOverrides } : {}),
    ...(options.boundToHeader
      ? {
          inputBindings: {
            supply_air_pressure: { asset: "air-001", member: "header_pressure" },
          },
        }
      : {}),
  });
  return { graph, runtime, scheduler, id: "robot-001" };
}

function read(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${String(v)}`);
  return v;
}

function readBool(s: Stack, member: string): boolean {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v !== "boolean") throw new Error(`${member} not boolean: ${String(v)}`);
  return v;
}

function faultsOf(s: Stack): ReadonlySet<string> {
  const node = s.graph.getNode(s.id);
  if (!node) throw new Error("no robot");
  return node.activeFaults;
}

function run(s: Stack, ticks: number, each?: () => void): void {
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    each?.();
  }
}

function mean(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function sample(s: Stack, member: string, ticks: number): number[] {
  const out: number[] = [];
  run(s, ticks, () => out.push(read(s, member)));
  return out;
}

function countActivations(s: Stack, fault: string, ticks: number): number {
  let count = 0;
  let was = false;
  run(s, ticks, () => {
    const now = faultsOf(s).has(fault);
    if (now && !was) count++;
    was = now;
  });
  return count;
}

describe("Industrial robot: arm at default parameters", () => {
  test("15 kg / 1.3 m arm runs at about 30 % load, 1.2 kW, 40 degC and a 12 s cycle", async () => {
    const s = await createRobot();
    run(s, 2400);
    const load = sample(s, "axis_load_pct", 600);
    // 12 + 0.9 * 15 kg * 1.3 m = 29.6 %
    expect(mean(load)).toBeGreaterThan(26);
    expect(mean(load)).toBeLessThan(33);
    // rated 3 kW * (0.12 + 0.0088 * 29.6) = 1.15 kW
    expect(mean(sample(s, "power_draw", 300))).toBeGreaterThan(1.0);
    expect(mean(sample(s, "power_draw", 300))).toBeLessThan(1.3);
    // 28 + 0.45 * 29.6 = 41.3 degC after several thermal time constants
    expect(read(s, "joint_temp")).toBeGreaterThan(38);
    expect(read(s, "joint_temp")).toBeLessThan(45);
    expect(mean(sample(s, "cycle_time", 300))).toBeGreaterThan(11.5);
    expect(mean(sample(s, "cycle_time", 300))).toBeLessThan(12.5);
    expect(readBool(s, "running")).toBe(true);
  });

  test("picks accumulate once per nominal cycle", async () => {
    const s = await createRobot();
    run(s, 1200);
    const before = read(s, "pick_count");
    let movingTicks = 0;
    run(s, 1200, () => {
      if (readBool(s, "running")) movingTicks++;
    });
    // One pick per 12 s of motion: about 100 in 1200 s
    expect(movingTicks).toBeGreaterThan(1100);
    expect(Math.abs(read(s, "pick_count") - before - movingTicks / 12)).toBeLessThanOrEqual(1);
  });

  test("stopping zeroes load, power, cycle and vacuum and freezes the pick counter", async () => {
    const s = await createRobot();
    run(s, 600);
    s.runtime.setMemberValue(s.id, "run_command", false);
    run(s, 30);
    const picks = read(s, "pick_count");
    expect(read(s, "axis_load_pct")).toBe(0);
    expect(read(s, "power_draw")).toBe(0);
    expect(read(s, "cycle_time")).toBe(0);
    expect(read(s, "vacuum_level")).toBe(0);
    expect(readBool(s, "running")).toBe(false);
    run(s, 120);
    expect(read(s, "pick_count")).toBe(picks);
    expect(read(s, "joint_temp")).toBeLessThan(40);
  });

  test("a healthy 8 bar header gives about 88 % vacuum and the robot never holds a charger", async () => {
    const s = await createRobot({ boundToHeader: true });
    run(s, 600);
    const vacuum = sample(s, "vacuum_level", 1200);
    expect(mean(vacuum)).toBeGreaterThan(85);
    expect(mean(vacuum)).toBeLessThan(91);
    expect(read(s, "charging")).toBe(0);
  });

  test("an arm holds 100 % battery and never raises an AMR-only fault over a day", async () => {
    const s = await createRobot({ seed: 3 });
    let socMin = 100;
    const seen = new Set<string>();
    run(s, 24 * HOUR, () => {
      socMin = Math.min(socMin, read(s, "battery_soc_pct"));
      for (const f of faultsOf(s)) seen.add(f);
    });
    expect(socMin).toBe(100);
    expect(seen.has("low_battery")).toBe(false);
    expect(seen.has("nav_blocked")).toBe(false);
    expect(seen.has("collision_stop")).toBe(false);
    expect(seen.has("joint_overtemp")).toBe(false);
    expect(seen.has("gripper_misgrip")).toBe(true);
  });
});

describe("Industrial robot: non-default parameters", () => {
  test("a 25 kg / 1.8 m arm on a 6 kW drive on a 6 s cycle loads, draws and counts more", async () => {
    const s = await createRobot({
      parameterOverrides: {
        payload_kg: 25,
        reach_m: 1.8,
        rated_power_kw: 6,
        nominal_cycle_s: 6,
      },
    });
    run(s, 2400);
    // 12 + 0.9 * 25 * 1.8 = 52.5 %
    const load = sample(s, "axis_load_pct", 600);
    expect(mean(load)).toBeGreaterThan(48);
    expect(mean(load)).toBeLessThan(57);
    // 6 kW * (0.12 + 0.0088 * 52.5) = 3.4 kW
    const power = mean(sample(s, "power_draw", 300));
    expect(power).toBeGreaterThan(3.1);
    expect(power).toBeLessThan(3.7);
    // 28 + 0.45 * 52.5 = 51.6 degC
    expect(read(s, "joint_temp")).toBeGreaterThan(48);
    expect(read(s, "joint_temp")).toBeLessThan(55);
    const cycle = mean(sample(s, "cycle_time", 300).filter((v) => v > 0));
    expect(cycle).toBeGreaterThan(5.7);
    expect(cycle).toBeLessThan(6.3);
    const picks = read(s, "pick_count");
    let movingTicks = 0;
    run(s, 600, () => {
      if (readBool(s, "running")) movingTicks++;
    });
    expect(movingTicks).toBeGreaterThan(560);
    expect(Math.abs(read(s, "pick_count") - picks - movingTicks / 6)).toBeLessThanOrEqual(1);
  });

  test("a worn heavy arm trips joint_overtemp, runs hotter and slows its cycle", async () => {
    const s = await createRobot({
      seed: 5,
      parameterOverrides: { payload_kg: 25, reach_m: 1.8, rated_power_kw: 6 },
    });
    run(s, 1800);
    const healthyTemp = read(s, "joint_temp");
    expect(healthyTemp).toBeLessThan(55);
    expect(s.runtime.maintainAsset(s.id, { reason: "manual", stage: "advanced_wear" })).toBe(true);

    // advanced_wear adds 12 degC and 15 % load: the housing crosses the 60 degC trip point
    let tripped = false;
    let peak = 0;
    for (let i = 0; i < 6 * HOUR && !tripped; i++) {
      s.scheduler.tick();
      peak = Math.max(peak, read(s, "joint_temp"));
      tripped = faultsOf(s).has("joint_overtemp");
    }
    expect(tripped).toBe(true);
    expect(peak).toBeGreaterThan(60);
    run(s, 60);
    expect(read(s, "joint_temp")).toBeGreaterThan(72);
    const moving = sample(s, "cycle_time", 60).filter((v) => v > 0);
    expect(mean(moving)).toBeGreaterThan(14.5);
  });
});

describe("Industrial robot: AMR variant", () => {
  test("a 100 kg tote AMR reads about 32 % load, 0.3 kW, no vacuum, and a 200 s trip", async () => {
    const s = await createRobot({ parameterOverrides: AMR_PARAMS, boundToHeader: true });
    run(s, 1800);
    // 14 + 0.1 * 100 + 0.2 * 40 = 32 %
    expect(mean(sample(s, "axis_load_pct", 600))).toBeGreaterThan(28);
    expect(mean(sample(s, "axis_load_pct", 600))).toBeLessThan(36);
    // 0.8 kW * (0.12 + 0.0088 * 32) = 0.32 kW
    expect(mean(sample(s, "power_draw", 300))).toBeGreaterThan(0.27);
    expect(mean(sample(s, "power_draw", 300))).toBeLessThan(0.37);
    expect(Math.max(...sample(s, "vacuum_level", 300))).toBe(0);
    expect(mean(sample(s, "cycle_time", 600))).toBeGreaterThan(190);
    expect(mean(sample(s, "cycle_time", 600))).toBeLessThan(210);
  });

  test("the pack starts at 80 % and discharges about 6 % per hour", async () => {
    const s = await createRobot({ parameterOverrides: AMR_PARAMS });
    run(s, 1);
    expect(read(s, "battery_soc_pct")).toBeGreaterThan(79.9);
    run(s, HOUR);
    // 0.32 kW / (6 * 0.8 kWh) = 6.7 % per hour
    const drop = 80 - read(s, "battery_soc_pct");
    expect(drop).toBeGreaterThan(5);
    expect(drop).toBeLessThan(8.5);
  });

  test("it works for hours, parks on the charger at 20 %, charges for an hour, and resumes near 90 %", async () => {
    const s = await createRobot({ parameterOverrides: AMR_PARAMS, seed: 9 });
    let socMin = 100;
    let socMax = 0;
    let chargeStart = -1;
    let chargeEnd = -1;
    let loadWhileCharging = 0;
    let socAtStart = 0;
    let socAtEnd = 0;
    let t = 0;
    run(s, 18 * HOUR, (): void => {
      t++;
      const soc = read(s, "battery_soc_pct");
      socMin = Math.min(socMin, soc);
      socMax = Math.max(socMax, soc);
      if (faultsOf(s).has("low_battery")) {
        if (chargeStart < 0) {
          chargeStart = t;
          socAtStart = soc;
        }
        expect(read(s, "charging")).toBe(1);
        loadWhileCharging = Math.max(loadWhileCharging, read(s, "axis_load_pct"));
      } else if (chargeStart >= 0 && chargeEnd < 0) {
        chargeEnd = t;
        socAtEnd = soc;
      }
    });
    expect(chargeStart).toBeGreaterThan(0);
    // First charge after about 10 h: (80 - 20) % at 6.7 % per hour
    expect(chargeStart).toBeGreaterThan(7 * HOUR);
    expect(chargeStart).toBeLessThan(12 * HOUR);
    expect(socAtStart).toBeGreaterThan(19);
    expect(socAtStart).toBeLessThan(20.1);
    expect(loadWhileCharging).toBeLessThan(1);
    expect(chargeEnd - chargeStart).toBeGreaterThan(3590);
    expect(chargeEnd - chargeStart).toBeLessThan(3620);
    // 0.7 C for an hour from 20 % reaches about 90 %
    expect(socAtEnd).toBeGreaterThan(86);
    expect(socAtEnd).toBeLessThan(93);
    expect(socMin).toBeGreaterThan(19);
    expect(socMax).toBeLessThan(93);
  });

  test("an AMR cannot misgrip, even with the shop air gone", async () => {
    const s = await createRobot({ parameterOverrides: AMR_PARAMS, boundToHeader: true });
    s.runtime.setMemberValue("air-001", "header_pressure", 0);
    const misgrips = countActivations(s, "gripper_misgrip", 6 * HOUR);
    expect(misgrips).toBe(0);
    expect(read(s, "vacuum_level")).toBe(0);
  });

  test("nav_blocked stalls the AMR for 90 s and clears by itself", async () => {
    const s = await createRobot({ parameterOverrides: AMR_PARAMS });
    run(s, 300);
    s.runtime.triggerFault(s.id, "nav_blocked");
    run(s, 10);
    expect(read(s, "axis_load_pct")).toBeLessThan(1);
    expect(readBool(s, "running")).toBe(false);
    run(s, 100);
    expect(faultsOf(s).has("nav_blocked")).toBe(false);
    expect(read(s, "axis_load_pct")).toBeGreaterThan(10);
  });
});

describe("Industrial robot: shop air coupling", () => {
  test("vacuum follows the regulated ejector inlet: flat above 7 bar, falling below it", async () => {
    const s = await createRobot({ boundToHeader: true });
    const meanAt = (bar: number): number => {
      s.runtime.setMemberValue("air-001", "header_pressure", bar);
      run(s, 30);
      return mean(sample(s, "vacuum_level", 600));
    };
    const at8 = meanAt(8);
    const at7 = meanAt(7);
    const at5 = meanAt(5);
    const at34 = meanAt(3.4);
    // 16 % per bar of inlet, inlet = header - 1.5 bar capped at 5.5 bar
    expect(Math.abs(at8 - at7)).toBeLessThan(3);
    expect(at8).toBeGreaterThan(84);
    expect(at5).toBeGreaterThan(52);
    expect(at5).toBeLessThan(60);
    expect(at34).toBeGreaterThan(26);
    expect(at34).toBeLessThan(34);
  });

  test("an unbound port holds a healthy 8 bar header", async () => {
    const s = await createRobot();
    run(s, 300);
    expect(mean(sample(s, "vacuum_level", 600))).toBeGreaterThan(84);
  });

  test("misgrips grow as the header sags and become continuous below about 6 bar", async () => {
    const total = async (bar: number): Promise<number> => {
      let count = 0;
      for (const seed of [21, 22, 23]) {
        const s = await createRobot({ seed, boundToHeader: true });
        s.runtime.setMemberValue("air-001", "header_pressure", bar);
        run(s, 60);
        count += countActivations(s, "gripper_misgrip", 2 * HOUR);
      }
      return count;
    };
    const healthy = await total(8);
    const sagging = await total(6.8);
    const starved = await total(5.5);
    // A few a day at 8 bar: well under 6 per 6 robot-hours
    expect(healthy).toBeLessThan(6);
    expect(sagging).toBeGreaterThan(healthy * 3);
    expect(sagging).toBeGreaterThan(20);
    // Each retry is a 25 s stop plus one tick: about 3 * 7200 / 26 = 830
    expect(starved).toBeGreaterThan(700);
    expect(starved).toBeLessThan(870);
  });

  test("a misgrip is a 25 s stop that clears by itself while the air is healthy", async () => {
    const s = await createRobot({ boundToHeader: true });
    run(s, 300);
    s.runtime.triggerFault(s.id, "gripper_misgrip");
    run(s, 5);
    expect(read(s, "axis_load_pct")).toBeLessThan(1);
    expect(read(s, "pick_count")).toBeGreaterThan(0);
    const picks = read(s, "pick_count");
    run(s, 15);
    expect(read(s, "pick_count")).toBe(picks);
    run(s, 15);
    expect(faultsOf(s).has("gripper_misgrip")).toBe(false);
    expect(read(s, "axis_load_pct")).toBeGreaterThan(10);
  });
});

describe("Industrial robot: lifecycle, protective stop and service", () => {
  test("collision_stop latches until ResetFault, then the arm moves again", async () => {
    const s = await createRobot();
    run(s, 300);
    s.runtime.triggerFault(s.id, "collision_stop");
    run(s, HOUR);
    expect(faultsOf(s).has("collision_stop")).toBe(true);
    expect(read(s, "axis_load_pct")).toBeLessThan(1);
    expect(readBool(s, "running")).toBe(false);
    expect(read(s, "power_draw")).toBeGreaterThan(0);
    const result = invokeMethod(s.id, "ResetFault", {}, s.runtime);
    expect(result.success).toBe(true);
    run(s, 60);
    expect(faultsOf(s).has("collision_stop")).toBe(false);
    expect(read(s, "axis_load_pct")).toBeGreaterThan(10);
  });

  test("worn suction cups: the critical stage lowers vacuum by 12 % and the arm raises collision_stop", async () => {
    const healthy = await createRobot({ seed: 8 });
    run(healthy, 600);
    const healthyVacuum = mean(sample(healthy, "vacuum_level", 600));

    const worn = await createRobot({ seed: 8 });
    expect(worn.runtime.maintainAsset(worn.id, { reason: "manual", stage: "critical" })).toBe(true);
    run(worn, 120);
    invokeMethod(worn.id, "ResetFault", {}, worn.runtime);
    const wornVacuum = mean(sample(worn, "vacuum_level", 600));
    expect(wornVacuum / healthyVacuum).toBeGreaterThan(0.84);
    expect(wornVacuum / healthyVacuum).toBeLessThan(0.92);

    let collided = false;
    run(worn, 4 * HOUR, () => {
      collided ||= faultsOf(worn).has("collision_stop");
    });
    expect(collided).toBe(true);
  });
});
