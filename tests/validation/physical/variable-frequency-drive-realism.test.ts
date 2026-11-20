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

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");
const SEED = 42;

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
}

async function createStack(withMotor: boolean, withPump = false): Promise<Stack> {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(SEED), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(
    await loadAssetModel(resolve(MODELS_DIR, "variable-frequency-drive.asset.yaml")),
  );
  runtime.spawn("variable-frequency-drive", 1, {
    assetName: "vfd",
    inputBindings: withMotor
      ? { load_current_a: { asset: "motor", member: "current_phase_a" } }
      : withPump
        ? { load_current_a: { asset: "pump", member: "motor_current" } }
        : {},
  });
  if (withPump) {
    runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, "centrifugal-pump.asset.yaml")));
    runtime.spawn("centrifugal-pump", 1, {
      assetName: "pump",
      parameterOverrides: { drive_follow: 1 },
      inputBindings: { drive_speed_rpm: { asset: "vfd", member: "output_speed_rpm" } },
    });
  }
  if (withMotor) {
    runtime.registerModel(
      await loadAssetModel(resolve(MODELS_DIR, "ac-induction-motor.asset.yaml")),
    );
    runtime.spawn("ac-induction-motor", 1, {
      assetName: "motor",
      parameterOverrides: { drive_follow: 1, rated_rpm: 1450 },
      inputBindings: { drive_speed_rpm: { asset: "vfd", member: "output_speed_rpm" } },
    });
  }
  return { graph, runtime, scheduler };
}

function val(s: Stack, member: string, assetId = "vfd"): number {
  const v = s.graph.getNode(assetId)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${v}`);
  return v;
}

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

function collect(s: Stack, member: string, ticks: number, assetId = "vfd"): number[] {
  const out: number[] = [];
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    out.push(val(s, member, assetId));
  }
  return out;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

function holdFrequency(s: Stack, hz: number): void {
  s.runtime.setMemberValue("vfd", "frequency_setpoint", hz);
}

describe("variable-frequency-drive realism", () => {
  test("ramps at 10 Hz/s, and speed and voltage are proportional to frequency", async () => {
    const s = await createStack(false);
    holdFrequency(s, 0);
    run(s, 10);
    expect(val(s, "output_frequency")).toBe(0);
    expect(val(s, "output_speed_rpm")).toBe(0);

    holdFrequency(s, 50);
    run(s, 2);
    expect(val(s, "output_frequency")).toBeGreaterThan(15);
    expect(val(s, "output_frequency")).toBeLessThan(25);
    expect(val(s, "output_voltage")).toBeCloseTo((val(s, "output_frequency") / 50) * 400, 1);
    run(s, 4);
    expect(val(s, "output_frequency")).toBeCloseTo(50, 1);
    expect(val(s, "output_speed_rpm")).toBeCloseTo(1450, 0);
    expect(val(s, "output_voltage")).toBeCloseTo(400, 0);

    // field weakening above base frequency: speed keeps rising, voltage stays at rated
    holdFrequency(s, 60);
    run(s, 3);
    expect(val(s, "output_speed_rpm")).toBeCloseTo(1740, 0);
    expect(val(s, "output_voltage")).toBeCloseTo(400, 0);
  });

  test("DC bus sits near 540 V and rises while a Stop decelerates the output", async () => {
    const s = await createStack(false);
    holdFrequency(s, 50);
    run(s, 30);
    const steady = collect(s, "dc_bus_voltage", 60);
    expect(mean(steady)).toBeGreaterThan(525);
    expect(mean(steady)).toBeLessThan(555);

    expect(invokeMethod("vfd", "Stop", {}, s.runtime).success).toBe(true);
    const braking = collect(s, "dc_bus_voltage", 6);
    expect(Math.max(...braking)).toBeGreaterThan(mean(steady) + 40);
    expect(Math.max(...braking)).toBeLessThan(700);
    run(s, 60);
    expect(val(s, "dc_bus_voltage")).toBeLessThan(mean(steady) + 30);
  });

  test("heatsink warms with output power: 30 Hz settles cooler than 50 Hz", async () => {
    const s = await createStack(false);
    holdFrequency(s, 30);
    run(s, 1500);
    const cool = val(s, "heatsink_temp");
    const lowPower = val(s, "output_power");
    holdFrequency(s, 50);
    run(s, 1500);
    expect(val(s, "output_power")).toBeGreaterThan(2 * lowPower);
    expect(val(s, "heatsink_temp")).toBeGreaterThan(cool + 10);
    expect(val(s, "heatsink_temp")).toBeLessThan(75);
  });

  test("a bound motor follows the drive speed and the drive reads the motor current", async () => {
    const s = await createStack(true);
    holdFrequency(s, 40);
    run(s, 120);
    const target = val(s, "output_speed_rpm");
    expect(target).toBeCloseTo((40 / 50) * 1450, 0);
    expect(Math.abs(val(s, "speed_feedback", "motor") - target)).toBeLessThan(15);

    holdFrequency(s, 25);
    run(s, 120);
    expect(Math.abs(val(s, "speed_feedback", "motor") - (25 / 50) * 1450)).toBeLessThan(15);

    const driveCurrent = collect(s, "output_current", 120);
    const motorCurrent = collect(s, "current_phase_a", 120, "motor");
    expect(mean(driveCurrent)).toBeGreaterThan(mean(motorCurrent) - 1);
    expect(mean(driveCurrent)).toBeLessThan(mean(motorCurrent) + 1);
  });

  test("a trip cuts the drive output and the motor coasts down at its own slew rate", async () => {
    const s = await createStack(true);
    holdFrequency(s, 50);
    run(s, 120);
    expect(val(s, "speed_feedback", "motor")).toBeGreaterThan(1400);

    s.runtime.triggerFault("vfd", "overcurrent");
    run(s, 2);
    expect(val(s, "output_frequency")).toBe(0);
    expect(val(s, "output_speed_rpm")).toBe(0);
    expect(val(s, "output_current")).toBe(0);
    expect(s.graph.getNode("vfd")?.members.get("active_fault_code")?.value).toBe("overcurrent");

    // the motor falls at its 320 rpm/s limit: still turning after 2 s, stopped after 6 s
    expect(val(s, "speed_feedback", "motor")).toBeGreaterThan(700);
    run(s, 4);
    expect(val(s, "speed_feedback", "motor")).toBeLessThan(50);
    expect(val(s, "output_frequency")).toBe(0);

    expect(invokeMethod("vfd", "ResetFault", {}, s.runtime).success).toBe(true);
    run(s, 2);
    expect(val(s, "output_frequency")).toBeGreaterThan(5);
    expect(val(s, "output_frequency")).toBeLessThan(25);
    run(s, 6);
    expect(val(s, "output_frequency")).toBeCloseTo(50, 0);
  });

  test("a drive-following pump runs at the drive speed, builds head with it, and its current reaches the drive", async () => {
    const s = await createStack(false, true);
    holdFrequency(s, 40);
    run(s, 240);
    expect(Math.abs(val(s, "speed_feedback", "pump") - (40 / 50) * 1450)).toBeLessThan(15);
    const slow = val(s, "discharge_pressure", "pump");
    holdFrequency(s, 50);
    run(s, 240);
    expect(Math.abs(val(s, "speed_feedback", "pump") - 1450)).toBeLessThan(15);
    // affinity law: head rises with speed squared
    expect(val(s, "discharge_pressure", "pump")).toBeGreaterThan(slow + 0.2);
    expect(val(s, "output_current")).toBeGreaterThan(5);
    expect(
      Math.abs(
        mean(collect(s, "output_current", 60)) - mean(collect(s, "motor_current", 60, "pump")),
      ),
    ).toBeLessThan(1.5);
  });
});
