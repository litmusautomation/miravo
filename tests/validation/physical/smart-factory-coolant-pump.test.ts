import { describe, expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const M3H_PER_LPM = 0.06;

describe("Smart factory: coolant pump", () => {
  test("the pump holds the chiller's coolant flow", async () => {
    const stack = await bootTemplate(builtinTemplatePath("smart-factory"), {
      seed: 7,
      timeMultiplier: 1,
    });
    for (let t = 0; t < 600; t++) stack.scheduler.tick();

    const chiller = stack.graph.getNode("chiller-001")?.memberDefs;
    expect(chiller?.get("coolant_flow_rate")?.unit).toBe("L/min");
    expect(chiller?.get("cooling_load_kw")?.unit).toBe("kW");
    expect(chiller?.get("supply_temp")?.unit).toBe("degC");
    expect(stack.graph.getNode("pump-001")?.memberDefs.get("flow_rate")?.unit).toBe("m3/h");
    let demandKJ = 0;
    let suppliedKJ = 0;
    for (let t = 0; t < 3600; t++) {
      demandKJ += stack.read("cnc-001", "cooling_demand_kw");
      stack.scheduler.tick();
      const loop = stack.read("chiller-001", "coolant_flow_rate") * M3H_PER_LPM;
      expect(loop).toBeGreaterThan(4.5);
      expect(loop).toBeLessThan(6.5);
      expect(Math.abs(stack.read("pump-001", "flow_rate") - loop)).toBeLessThan(1.5);
      expect(stack.read("pump-001", "speed_feedback")).toBeGreaterThan(800);
      suppliedKJ += stack.read("chiller-001", "cooling_load_kw");
    }
    expect(demandKJ / 3600).toBeGreaterThan(5);
    expect(demandKJ / 3600).toBeLessThan(9);
    expect(Math.abs(suppliedKJ / demandKJ - 1)).toBeLessThan(0.01);
    expect(stack.errors).toEqual([]);
  });

  test("lost circulation heats the sump before a CNC trip; residual load cools it on restart", async () => {
    const s = await bootTemplate(builtinTemplatePath("smart-factory"), {
      seed: 11,
      timeMultiplier: 1,
    });
    const cnc = (key: string) => s.read("cnc-001", key);
    const run = (seconds: number) => {
      for (let t = 0; t < seconds; t++) s.scheduler.tick();
    };
    run(600);
    expect(cnc("sump_temp")).toBeGreaterThan(20);
    expect(cnc("sump_temp")).toBeLessThan(25);
    expect(cnc("cooling_delivered_kw")).toBeGreaterThan(4);
    expect(invokeMethod("pump-001", "Stop", {}, s.runtime).success).toBe(true);
    run(100);
    expect(s.read("pump-001", "flow_rate")).toBe(0);
    expect(s.read("chiller-001", "cooling_load_kw")).toBe(0);
    expect(cnc("cooling_delivered_kw")).toBe(0);
    expect(cnc("sump_temp")).toBeGreaterThan(24);
    expect(cnc("sump_temp")).toBeLessThan(28);
    const before = cnc("good_count");
    run(400);
    expect(cnc("good_count")).toBeGreaterThan(before);
    expect(cnc("sump_temp")).toBeGreaterThan(36.5);
    expect(s.graph.getNode("cnc-001")?.members.get("stop_reason")?.value).toBe("coolant_overtemp");
    const atTrip = cnc("good_count");
    const attempts = atTrip + cnc("scrap_count");
    const progress = cnc("cycle_progress");
    const serial = cnc("serial_seq");
    const down = cnc("time_down_unplanned_s");
    expect(progress).toBeGreaterThan(0);
    for (let t = 0; t < 180; t++) {
      s.scheduler.tick();
      expect(cnc("sump_temp")).toBeGreaterThan(36);
      expect(cnc("coolant_run_inhibit")).toBe(1);
      expect(cnc("cycle_progress")).toBe(progress);
      expect(cnc("serial_seq")).toBe(serial);
      expect(cnc("good_count") + cnc("scrap_count")).toBe(attempts);
    }
    expect(cnc("time_down_unplanned_s") - down).toBeCloseTo(180, 5);
    expect(cnc("cooling_demand_kw")).toBeGreaterThan(8);
    expect(invokeMethod("pump-001", "Start", {}, s.runtime).success).toBe(true);
    let released = false;
    for (let t = 0; t < 900; t++) {
      s.scheduler.tick();
      if (!released && cnc("coolant_run_inhibit") === 0) {
        expect(cnc("sump_temp")).toBeLessThanOrEqual(34);
        released = true;
      }
      if (!released) {
        expect(cnc("cycle_progress")).toBe(progress);
        expect(cnc("good_count") + cnc("scrap_count")).toBe(attempts);
      }
    }
    expect(released).toBe(true);
    expect(s.read("pump-001", "flow_rate")).toBeGreaterThan(4.5);
    expect(cnc("sump_temp")).toBeLessThan(26);
    expect(cnc("good_count")).toBeGreaterThan(atTrip + 15);
    expect(s.errors).toEqual([]);
  });
});
