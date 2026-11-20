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
 * Physical realism validation for the flow-control-valve model.
 *
 * Loads the ACTUAL built-in model through the full engine pipeline and asserts valve physics:
 * the three flow characteristics, the sqrt(dP) law (Q = 0.865 Cv f sqrt(dP / SG)), the stroke
 * speed, the inlet pressure bound to a centrifugal pump, and the fault signatures. Process
 * values (before the observation layer) are read so sensor noise does not blur the physics.
 *
 * One tick = 1 simulated second. Run: bun test tests/validation/physical/flow-control-valve-realism.test.ts
 */

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");
const CV = 63;
const KV = 0.865;

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
}

interface ValveOptions {
  readonly parameters?: Record<string, number>;
  readonly withPump?: boolean;
}

async function createStack(options: ValveOptions = {}): Promise<Stack> {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(42), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, "flow-control-valve.asset.yaml")));
  if (options.withPump) {
    runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, "centrifugal-pump.asset.yaml")));
    runtime.spawn("centrifugal-pump", 1, { assetName: "pump" });
  }
  runtime.spawn("flow-control-valve", 1, {
    assetName: "valve",
    parameterOverrides: options.parameters,
    inputBindings: options.withPump
      ? { inlet_pressure_bar: { asset: "pump", member: "discharge_pressure" } }
      : undefined,
  });
  return { graph, runtime, scheduler };
}

function proc(s: Stack, member: string, assetId = "valve"): number {
  const v = s.graph.getNode(assetId)?.previousProcessValues.get(member);
  if (typeof v !== "number") throw new Error(`${member} process value not numeric: ${v}`);
  return v;
}

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

function sample(s: Stack, ticks: number, read: () => number): number[] {
  const out: number[] = [];
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    out.push(read());
  }
  return out;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

function relativeFlow(s: Stack): number {
  return proc(s, "flow_rate") / (KV * CV * Math.sqrt(proc(s, "differential_pressure_bar")));
}

function setOpening(s: Stack, pct: number): void {
  expect(s.runtime.setMemberValue("valve", "position_setpoint", pct)).toBe(true);
}

describe("flow-control-valve realism", () => {
  test.each([
    { characteristic: 0, name: "linear", half: 0.5 },
    { characteristic: 1, name: "equal-percentage", half: 50 ** -0.5 },
    { characteristic: 2, name: "quick-open", half: Math.sqrt(0.5) },
  ])("$name valve passes the characteristic's share of full flow at 50 % travel", async (c) => {
    const s = await createStack({ parameters: { characteristic: c.characteristic } });
    setOpening(s, 100);
    run(s, 60);
    const full = sample(s, 10, () => relativeFlow(s));
    expect(mean(full)).toBeCloseTo(1, 2);
    // Full-open flow is Kv sqrt(dP) with dP = 4 - 2 bar (+ wander) on the nominal DN50 Cv of 63
    expect(proc(s, "flow_rate") / Math.sqrt(proc(s, "differential_pressure_bar"))).toBeCloseTo(
      KV * CV,
      0,
    );

    setOpening(s, 50);
    run(s, 60);
    expect(mean(sample(s, 10, () => relativeFlow(s)))).toBeCloseTo(c.half, 2);
  });

  test("flow scales with the square root of the differential pressure", async () => {
    const low = await createStack({ parameters: { inlet_pressure_nominal_bar: 3 } });
    const high = await createStack({ parameters: { inlet_pressure_nominal_bar: 6 } });
    for (const s of [low, high]) setOpening(s, 100);
    run(low, 30);
    run(high, 30);
    const lowFlow = sample(low, 300, () => proc(low, "flow_rate"));
    const highFlow = sample(high, 300, () => proc(high, "flow_rate"));
    const lowDp = sample(low, 1, () => proc(low, "differential_pressure_bar"));
    expect(lowDp[0]).toBeGreaterThan(0.7);
    expect(lowDp[0]).toBeLessThan(1.3);
    // dP 1 -> 4 bar doubles the flow; the wander in dP moves the ratio only slightly
    expect(mean(highFlow) / mean(lowFlow)).toBeGreaterThan(1.85);
    expect(mean(highFlow) / mean(lowFlow)).toBeLessThan(2.15);
    expect(
      proc(high, "flow_rate") / Math.sqrt(proc(high, "differential_pressure_bar")),
    ).toBeCloseTo(KV * CV, 0);
  });

  test("a valve bound to a pump follows its discharge pressure, speed changes and stop", async () => {
    const s = await createStack({ withPump: true });
    setOpening(s, 100);
    run(s, 600);
    const gap = sample(s, 120, () =>
      Math.abs(proc(s, "inlet_pressure") - proc(s, "discharge_pressure", "pump")),
    );
    expect(Math.max(...gap)).toBeLessThan(0.05);
    const base = mean(sample(s, 60, () => proc(s, "flow_rate")));
    // 3.4 bar discharge against 2 bar downstream: ~64 m3/h at full open
    expect(base).toBeGreaterThan(55);
    expect(base).toBeLessThan(75);

    // 1600 rpm lifts the pump to ~4.5 bar: dP 1.4 -> 2.5 bar, flow x sqrt(2.5 / 1.4)
    s.runtime.setMemberValue("pump", "speed_command", 1600);
    run(s, 300);
    const faster = mean(sample(s, 60, () => proc(s, "flow_rate")));
    expect(faster / base).toBeGreaterThan(1.2);
    expect(faster / base).toBeLessThan(1.45);

    s.runtime.setMemberValue("pump", "run_command", false);
    run(s, 120);
    expect(mean(sample(s, 60, () => proc(s, "flow_rate")))).toBeLessThan(0.3 * base);
  });

  test("travel follows a setpoint step at the 5 %/s stroke speed", async () => {
    const s = await createStack();
    setOpening(s, 20);
    run(s, 100);
    expect(Math.abs(proc(s, "travel_pct") - 20)).toBeLessThan(0.5);

    setOpening(s, 80);
    const travel = sample(s, 20, () => proc(s, "travel_pct"));
    // 5 %/s: halfway after 6 s, never faster, home within ~12 s
    expect(travel[5]).toBeGreaterThan(47);
    expect(travel[5]).toBeLessThan(53);
    const steps = travel.map((v, i) => v - (i === 0 ? 20 : (travel[i - 1] ?? v)));
    expect(Math.max(...steps)).toBeLessThan(5.01);
    expect(Math.abs((travel.at(-1) ?? 0) - 80)).toBeLessThan(0.5);
    expect(Math.abs(proc(s, "position_feedback_pct") - 80)).toBeLessThan(0.7);
  });

  test("stroke_time_s sets the stroke speed: 4 s from closed to fully open", async () => {
    const s = await createStack({ parameters: { stroke_time_s: 4 } });
    setOpening(s, 0);
    run(s, 30);
    expect(proc(s, "travel_pct")).toBeLessThan(0.5);

    setOpening(s, 100);
    const travel = sample(s, 6, () => proc(s, "travel_pct"));
    // 25 %/s: a quarter after 1 s, half after 2 s, fully open after 4 s
    expect(travel[0]).toBeCloseTo(25, 0);
    expect(travel[1]).toBeCloseTo(50, 0);
    expect(travel[3]).toBeGreaterThan(99.5);
  });

  test("a three-way valve splits the full body flow between forward and divert by travel", async () => {
    const s = await createStack({ parameters: { three_way: 1 } });
    for (const [opening, share] of [
      [90, 0.9],
      [10, 0.1],
    ] as const) {
      setOpening(s, opening);
      run(s, 60);
      const total = proc(s, "flow_rate");
      // the diverting plug passes full capacity at any travel: Kv sqrt(dP)
      expect(total / Math.sqrt(proc(s, "differential_pressure_bar"))).toBeCloseTo(KV * CV, 0);
      expect(proc(s, "forward_flow_m3h") / total).toBeCloseTo(share, 2);
      expect(proc(s, "forward_flow_m3h") + proc(s, "divert_flow_m3h")).toBeCloseTo(total, 6);
      const diverting = s.graph.getNode("valve")?.members.get("diverting")?.value;
      expect(diverting).toBe(opening < 50);
    }

    const twoWay = await createStack();
    setOpening(twoWay, 10);
    run(twoWay, 60);
    expect(proc(twoWay, "divert_flow_m3h")).toBe(0);
    expect(proc(twoWay, "forward_flow_m3h")).toBeCloseTo(proc(twoWay, "flow_rate"), 6);
  });

  test("air loss fades the actuator, then the spring drives the valve to its fail position", async () => {
    const closed = await createStack();
    setOpening(closed, 70);
    run(closed, 90);
    closed.runtime.triggerFault("valve", "actuator_air_loss");
    run(closed, 10);
    expect(proc(closed, "travel_pct")).toBeGreaterThan(65);
    run(closed, 80);
    expect(proc(closed, "travel_pct")).toBeLessThan(0.5);
    expect(proc(closed, "actuator_pressure_bar")).toBeLessThan(0.05);
    expect(proc(closed, "flow_rate")).toBeLessThan(0.5);

    const open = await createStack({ parameters: { fail_position_pct: 100 } });
    setOpening(open, 20);
    run(open, 60);
    open.runtime.triggerFault("valve", "actuator_air_loss");
    run(open, 90);
    expect(proc(open, "travel_pct")).toBeGreaterThan(99.5);
    expect(relativeFlow(open)).toBeGreaterThan(0.99);
  });

  test("seat leakage passes flow with the valve shut", async () => {
    const s = await createStack();
    setOpening(s, 0);
    run(s, 150);
    expect(proc(s, "travel_pct")).toBeLessThan(0.5);
    expect(mean(sample(s, 20, () => proc(s, "flow_rate")))).toBeLessThan(0.1);

    s.runtime.triggerFault("valve", "seat_leakage");
    run(s, 900);
    expect(proc(s, "travel_pct")).toBeLessThan(0.5);
    // ~3 % of full-open capacity: 0.03 x 54.5 x sqrt(2) = 2.3 m3/h
    const leak = sample(s, 20, () => relativeFlow(s));
    expect(mean(leak)).toBeGreaterThan(0.025);
    expect(mean(leak)).toBeLessThan(0.035);
    expect(proc(s, "flow_rate")).toBeGreaterThan(1.5);
  });

  test("stiction holds small command changes, then the stem slips on a larger one", async () => {
    const s = await createStack();
    setOpening(s, 50);
    run(s, 100);
    s.runtime.triggerFault("valve", "stiction");
    run(s, 400);
    expect(proc(s, "stiction_band_pct")).toBeGreaterThan(2);
    const before = proc(s, "travel_pct");

    setOpening(s, before + 1.2);
    run(s, 60);
    expect(Math.abs(proc(s, "travel_pct") - before)).toBeLessThan(0.3);

    setOpening(s, before + 4.5);
    run(s, 60);
    const moved = proc(s, "travel_pct") - before;
    expect(moved).toBeGreaterThan(1.5);
    expect(moved).toBeLessThan(4.6);
  });

  test("positioner drift offsets the feedback from the true travel", async () => {
    const s = await createStack();
    setOpening(s, 50);
    run(s, 100);
    s.runtime.triggerFault("valve", "positioner_drift");
    run(s, 800);
    const offset = sample(s, 20, () => proc(s, "position_feedback_pct") - proc(s, "travel_pct"));
    expect(mean(offset)).toBeGreaterThan(4.5);
    expect(mean(offset)).toBeLessThan(5.5);
  });

  test("a low cavitation index raises the valve vibration and trips the cavitation fault", async () => {
    const benign = await createStack();
    const harsh = await createStack({
      parameters: { inlet_pressure_nominal_bar: 5, outlet_pressure_nominal_bar: 0.5 },
    });
    for (const s of [benign, harsh]) setOpening(s, 80);
    run(benign, 120);
    run(harsh, 120);
    // sigma = (P1 + 1.013 - 0.032) / dP: 2.5 at 4 -> 2 bar, 1.1 at 5 -> 0.5 bar
    expect(mean(sample(benign, 60, () => proc(benign, "cavitation_index")))).toBeGreaterThan(2.2);
    expect(mean(sample(harsh, 60, () => proc(harsh, "cavitation_index")))).toBeLessThan(1.4);

    const quiet = sample(benign, 3600, () => proc(benign, "vibration_velocity"));
    const codes: string[] = [];
    const loud = sample(harsh, 3600, () => {
      codes.push(String(harsh.graph.getNode("valve")?.members.get("active_fault_code")?.value));
      return proc(harsh, "vibration_velocity");
    });
    expect(mean(loud) / mean(quiet)).toBeGreaterThan(2.5);
    expect(codes).toContain("cavitation");
    expect(proc(benign, "cavitation_intensity_pu")).toBe(0);
  });
});
