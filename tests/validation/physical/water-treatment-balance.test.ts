import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const RAW = { duty: "pump-001", standby: "pump-002" };
const DIST = { duty: "pump-005", standby: "pump-006" };
const SKID = "pump-003";
const BLOWER = "compressor-001";
const MIXER = "motor-001";
const SLUDGE = "pump-004";
const RAW_TANK = "tank-001";
const CLARIFIER = "tank-002";
const CLEAR_WELL = "tank-003";
const M3H_PER_LPS = 3.6;

async function boot(timeMultiplier = 1) {
  const stack = await bootTemplate(builtinTemplatePath("water-treatment"), {
    seed: 11,
    timeMultiplier,
  });
  const run = (ticks: number): void => {
    for (let i = 0; i < ticks; i++) stack.scheduler.tick();
  };
  const process = (id: string, tag: string) => {
    const value = stack.graph.getNode(id)?.previousProcessValues.get(tag);
    if (typeof value !== "number") throw new Error(`Missing ${id}.${tag}`);
    return value;
  };
  return { stack, run, process };
}

describe("Water treatment: pumps", () => {
  test("duty pumps run while both standbys stand still", async () => {
    const { stack, run } = await boot();
    run(600);

    for (const pair of [RAW, DIST]) {
      expect(stack.read(pair.duty, "speed_feedback")).toBeGreaterThan(500);
      expect(stack.read(pair.duty, "flow_rate")).toBeGreaterThan(40);
      expect(stack.read(pair.standby, "speed_feedback")).toBe(0);
      expect(stack.read(pair.standby, "flow_rate")).toBe(0);
    }
    expect(stack.errors).toEqual([]);
  });

  test("sludge drive draws current and counts elapsed hours only while running", async () => {
    const { stack, run, process } = await boot(30);
    run(20);
    const hours = () => process(SLUDGE, "runtime_hours");
    const start = hours();
    for (let tick = 0; tick < 120; tick++) {
      run(1);
      expect(process(SLUDGE, "flow_rate")).toBeGreaterThan(1);
      expect(process(SLUDGE, "motor_current")).toBeGreaterThan(0);
      expect(stack.read(SLUDGE, "motor_current")).toBeGreaterThan(0);
    }
    expect(hours() - start).toBeCloseTo(1, 6);
    stack.runtime.triggerFault(SLUDGE, "bearing_seizure");
    run(1);
    const stopped = hours();
    run(2);
    expect(process(SLUDGE, "motor_current")).toBe(0);
    expect(process(SLUDGE, "flow_rate")).toBe(0);
    expect(hours()).toBe(stopped);
    stack.runtime.clearFault(SLUDGE, "bearing_seizure");
    run(2);
    expect(process(SLUDGE, "flow_rate")).toBeGreaterThan(1);
    expect(hours()).toBeGreaterThan(stopped);
    expect(stack.errors).toEqual([]);
  });

  test("loss of both intake pumps exhausts finite storage and stops treatment until refill", async () => {
    const { stack, run, process } = await boot(30);
    run(20);
    for (const id of [RAW.duty, RAW.standby]) stack.runtime.triggerFault(id, "bearing_seizure");
    run(120);
    expect(process(RAW_TANK, "inventory_percent")).toBeCloseTo(5, 3);
    expect(process(CLARIFIER, "inflow_rate")).toBeCloseTo(0, 9);
    expect(process(CLEAR_WELL, "outflow_rate")).toBeGreaterThan(10);
    run(240);
    for (const id of [RAW_TANK, CLARIFIER, CLEAR_WELL]) {
      const remaining = process(id, "inventory_percent");
      expect(remaining).toBeGreaterThanOrEqual(5);
      expect(remaining).toBeLessThan(id === CLEAR_WELL ? 6 : 5.001);
      expect(process(id, "inflow_rate")).toBeCloseTo(0, 9);
    }
    for (const id of [SKID, SLUDGE, DIST.duty]) expect(process(id, "flow_rate")).toBe(0);
    expect(process(DIST.duty, "speed_feedback")).toBe(0);
    expect(process(DIST.duty, "differential_head")).toBeCloseTo(0, 6);
    expect(process(MIXER, "speed_feedback")).toBe(0);
    expect(process(BLOWER, "discharge_flow")).toBe(0);
    for (const id of [RAW.duty, RAW.standby]) stack.runtime.clearFault(id, "bearing_seizure");
    run(120);
    expect(process(CLARIFIER, "inflow_rate")).toBeGreaterThan(15);
    expect(process(DIST.duty, "flow_rate")).toBeCloseTo(60, 3);
    expect(stack.errors).toEqual([]);
  });

  test.each([RAW, DIST])(
    "a tripped $duty hands over to $standby until reset",
    async ({ duty, standby }) => {
      const { stack, run, process } = await boot();
      run(600);
      stack.runtime.triggerFault(duty, "bearing_seizure");
      run(5);
      expect(process(standby, "flow_rate")).toBe(0);
      run(55);
      expect(stack.read(duty, "speed_feedback")).toBeLessThan(50);
      expect(stack.read(standby, "speed_feedback")).toBeGreaterThan(500);
      expect(stack.read(standby, "flow_rate")).toBeGreaterThan(40);
      run(240);
      expect(process(standby, "flow_rate")).toBeGreaterThan(55);
      stack.runtime.clearFault(duty, "bearing_seizure");
      let rpm = process(duty, "speed_feedback");
      const distribution = duty === DIST.duty;
      const ratedHead = distribution ? 25 : 18;
      const ratedFlow = distribution ? 120 : 200;
      const target = process(standby, "flow_rate");
      let deficit = 0;
      for (let second = 1; second <= 45; second++) {
        const dutyBar = process(duty, "discharge_pressure");
        const standbyBar = process(standby, "discharge_pressure");
        run(1);
        const speed = process(duty, "speed_feedback");
        expect(speed - rpm).toBeLessThanOrEqual(220.001);
        rpm = speed;
        const delivery = process(duty, "flow_rate") + process(standby, "flow_rate");
        const requiredHead = ratedHead * (delivery / ratedFlow) ** 2;
        for (const id of [duty, standby]) {
          if (process(id, "flow_rate") === 0) continue;
          expect(process(id, "differential_head")).toBeGreaterThanOrEqual(requiredHead - 1e-6);
          expect(process(id, "discharge_pressure")).toBeGreaterThanOrEqual(
            id === duty ? standbyBar : dutyBar,
          );
        }
        expect(delivery).toBeLessThanOrEqual(1.01 * target);
        deficit += Math.max(0, 1 - delivery / target);
        if (second >= 15) expect(delivery).toBeGreaterThanOrEqual(0.9 * target);
      }
      expect(deficit).toBeLessThan(10);
      if (distribution) {
        expect(process(duty, "flow_rate")).toBeCloseTo(process(SKID, "municipal_demand_m3h"), 1);
      }
      expect(process(duty, "flow_rate")).toBeGreaterThan(55);
      expect(process(standby, "flow_rate")).toBe(0);
      expect(stack.errors).toEqual([]);
    },
  );
});

describe("Water treatment: process controls", () => {
  test("morning demand increases treatment, intake and distribution from overnight service", async () => {
    const { stack, run, process } = await boot(180);
    for (const [id, member, unit] of [
      [SLUDGE, "motor_current", "A"],
      [SLUDGE, "runtime_hours", "h"],
      [DIST.duty, "speed_feedback", "rpm"],
      [SKID, "municipal_demand_m3h", "m3/h"],
      [SKID, "flow_rate", "m3/h"],
      [SKID, "dose_mg_l", "mg/L"],
      [SKID, "air_draw_cfm", "cfm"],
      [SKID, "air_pressure_bar", "bar"],
      [SKID, "treatment_service_pu", "pu"],
      [MIXER, "power_draw", "kW"],
      [CLARIFIER, "transfer_lps", "L/s"],
      [CLEAR_WELL, "inventory_percent", "%"],
      [DIST.duty, "flow_rate", "m3/h"],
    ] as const)
      expect(stack.graph.getNode(id)?.memberDefs.get(member)?.unit, member).toBe(unit);
    run(100);
    expect(process(DIST.duty, "flow_rate")).toBeCloseTo(60, 3);
    expect(process(RAW.duty, "flow_rate")).toBeCloseTo(61.21, 1);
    const nightPower = process(MIXER, "power_draw");
    expect(nightPower).toBeGreaterThan(1);
    expect(process(SKID, "air_draw_cfm")).toBeCloseTo(36, 0);
    expect(process(SKID, "flow_rate")).toBeCloseTo(0.01224, 5);
    run(40);
    expect(process(SKID, "municipal_demand_m3h")).toBeCloseTo(108, 1);
    // At the crest of the 24 m³/h per hour ramp the drive and header lag demand by 5–12 s.
    const lagSeconds = (108 - process(DIST.duty, "flow_rate")) * (3600 / 24);
    expect(lagSeconds).toBeWithin(5, 12);
    expect(process(RAW.duty, "flow_rate")).toBeGreaterThan(90);
    expect(process(SKID, "air_draw_cfm")).toBeGreaterThan(55);
    expect(process(SKID, "flow_rate")).toBeGreaterThan(0.019);
    expect(process(MIXER, "power_draw")).toBeGreaterThan(1.4 * nightPower);
    expect(process(SKID, "dose_mg_l")).toBeCloseTo(20, 6);
    const wasteFraction =
      process(SLUDGE, "flow_rate") / (M3H_PER_LPS * process(CLARIFIER, "transfer_lps"));
    expect(wasteFraction).toBeCloseTo(0.02, 4);
    expect(process(SKID, "treatment_service_pu")).toBeGreaterThan(0.99);
    expect(stack.errors).toEqual([]);
  });

  test.each([
    [SKID, "loss_of_prime"],
    [MIXER, "winding_burnout"],
    [BLOWER, "bearing_seizure"],
  ])("%s %s impairs treatment, not hydraulic throughput", async (id, fault) => {
    const { stack, run, process } = await boot();
    run(600);
    expect(process(SKID, "treatment_service_pu")).toBeGreaterThan(0.99);
    stack.runtime.triggerFault(id, fault);
    if (id === BLOWER) {
      run(40);
      expect(process(SKID, "treatment_service_pu")).toBeGreaterThan(0.99);
      run(750);
      expect(process(SKID, "air_pressure_bar")).toBeLessThan(0.45);
    } else run(20);
    expect(process(SKID, "treatment_service_pu")).toBeLessThan(0.05);
    expect(process(CLARIFIER, "transfer_lps")).toBeGreaterThan(15);
    stack.runtime.clearFault(id, fault);
    run(90);
    expect(process(SKID, "treatment_service_pu")).toBeGreaterThan(0.99);
    expect(stack.errors).toEqual([]);
  });
});

describe("Water treatment: water balance", () => {
  test("each vessel balances actual transfers, dosing, waste and leakage through restriction and recovery", async () => {
    const { stack, run, process } = await boot();
    run(600);
    const litres = (id: string, capacity: number) =>
      (process(id, "inventory_percent") * capacity) / 100;
    const pump = (id: string) => process(id, "flow_rate") / M3H_PER_LPS;
    const feed = () => process(CLARIFIER, "transfer_lps");
    const clarified = () => process(CLEAR_WELL, "transfer_lps");
    const raw = () => litres(RAW_TANK, 60000);
    const basin = () => litres(CLARIFIER, 40000);
    const well = () => litres(CLEAR_WELL, 80000);
    const before = feed();
    const pressure = () => process(SKID, "air_pressure_bar");
    const initialPressure = pressure();
    let freeAirSupplied = 0;
    let freeAirUsed = 0;
    stack.runtime.triggerFault(CLARIFIER, "inlet_valve_stuck");
    stack.runtime.triggerFault(CLEAR_WELL, "outlet_leak");
    for (let second = 1; second <= 900; second++) {
      const intake = pump(RAW.duty) + pump(RAW.standby);
      const delivery = pump(DIST.duty) + pump(DIST.standby);
      const expectedRaw = raw() + intake - feed();
      const expectedBasin = basin() + pump(SKID) - pump(SLUDGE) - clarified();
      const expectedWell = well() - delivery;
      freeAirSupplied += (process(BLOWER, "discharge_flow") * 28.317) / 60;
      run(1);
      freeAirUsed += (process(SKID, "air_draw_cfm") * 28.317) / 60;
      expect(pressure()).toBeGreaterThan(1.5);
      expect(pressure()).toBeLessThan(2.1);
      const leak = process(CLEAR_WELL, "leak_lps");
      expect(raw()).toBeCloseTo(expectedRaw, 6);
      expect(basin()).toBeCloseTo(expectedBasin + feed(), 6);
      expect(well()).toBeCloseTo(expectedWell + clarified() - leak, 6);
      if (second === 10) {
        expect(feed()).toBeLessThan(before / 4);
        expect(leak).toBeCloseTo(1.8, 6);
        expect(process(SKID, "flow_rate")).toBeLessThan(0.005);
      }
    }
    const storedAirChange = (4000 * (pressure() - initialPressure)) / 1.013;
    expect(Math.abs(freeAirSupplied - freeAirUsed - storedAirChange)).toBeLessThan(
      0.01 * freeAirUsed,
    );
    expect(feed()).toBeGreaterThan(15);
    expect(process(CLEAR_WELL, "leak_lps")).toBe(0);
    expect(stack.errors).toEqual([]);
  });

  test("flows agree between neighbours and levels hold over four hours of the day", async () => {
    const { stack, run } = await boot();
    run(600);

    const levels = new Map<string, { min: number; max: number }>();
    for (let t = 0; t < 4 * 3600; t++) {
      stack.scheduler.tick();
      for (const id of [RAW_TANK, CLARIFIER, CLEAR_WELL]) {
        const level = stack.read(id, "level_percent");
        const seen = levels.get(id) ?? { min: level, max: level };
        levels.set(id, { min: Math.min(seen.min, level), max: Math.max(seen.max, level) });
      }
    }

    const rawIn = stack.read(RAW_TANK, "inflow_rate");
    const rawPumps =
      (stack.read(RAW.duty, "flow_rate") + stack.read(RAW.standby, "flow_rate")) / M3H_PER_LPS;
    expect(Math.abs(rawIn - rawPumps)).toBeLessThan(0.5);
    const rawAndDose =
      stack.read(RAW_TANK, "outflow_rate") + stack.read(SKID, "flow_rate") / M3H_PER_LPS;
    expect(Math.abs(rawAndDose - stack.read(CLARIFIER, "inflow_rate"))).toBeLessThan(0.5);
    const clarifierDraw =
      stack.read(CLEAR_WELL, "inflow_rate") + stack.read(SLUDGE, "flow_rate") / M3H_PER_LPS;
    expect(Math.abs(stack.read(CLARIFIER, "outflow_rate") - clarifierDraw)).toBeLessThan(2);
    const distPumps =
      (stack.read(DIST.duty, "flow_rate") + stack.read(DIST.standby, "flow_rate")) / M3H_PER_LPS;
    expect(Math.abs(stack.read(CLEAR_WELL, "outflow_rate") - distPumps)).toBeLessThan(2);

    for (const [id, { min, max }] of levels) {
      expect(min, `${id} min`).toBeGreaterThan(10);
      expect(max, `${id} max`).toBeLessThan(80);
    }
    expect(stack.errors).toEqual([]);
  });
});
