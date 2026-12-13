import { describe, expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import type { TemplateStack } from "../template-stack.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const MINUTE = 60;

async function boot(seed = 11): Promise<TemplateStack> {
  return bootTemplate(builtinTemplatePath("smart-factory"), { seed, timeMultiplier: 1 });
}

function run(s: TemplateStack, ticks: number, each?: () => void): void {
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    each?.();
  }
}

function text(s: TemplateStack, id: string, member: string): string {
  return String(s.graph.getNode(id)?.members.get(member)?.value);
}

function active(s: TemplateStack, id: string, fault: string): boolean {
  return s.graph.getNode(id)?.activeFaults.has(fault) ?? false;
}

describe("Smart factory: robots on the line", () => {
  test("the robot stations keep up with the CNC and the line stays CNC-limited", async () => {
    const s = await boot();
    run(s, 2 * 3600);

    const cnc = s.read("cnc-001", "good_count");
    // 45 s cycle: about 160 parts in 2 h, less the first cycle
    expect(cnc).toBeGreaterThan(150);
    expect(cnc).toBeLessThan(162);
    // The unload arm hands over what the CNC makes: only the 10-part buffer and one part in
    // process separate them, and it drops about 0.2 % of parts
    expect(s.read("robot-001", "good_count")).toBeGreaterThan(cnc - 12);
    expect(s.read("robot-002", "good_count")).toBeGreaterThan(
      s.read("test-001", "good_count") - 12,
    );
    expect(s.read("robot-002", "good_count")).toBeGreaterThan(0.9 * cnc);
    expect(s.read("robot-001", "time_blocked_s")).toBe(0);
    expect(s.read("robot-001", "time_down_unplanned_s")).toBeLessThan(120);
    expect(s.read("robot-002", "time_down_unplanned_s")).toBeLessThan(150);
    expect(s.errors).toEqual([]);
  });

  test("a protective stop on the unload arm starves the washer, blocks the CNC, and ResetFault restores the line", async () => {
    const s = await boot();
    run(s, 30 * MINUTE);
    expect(text(s, "robot-001", "state_label")).not.toBe("down_unplanned");

    s.runtime.triggerFault("robot-001", "collision_stop");
    run(s, 10);
    expect(text(s, "robot-001", "state_label")).toBe("down_unplanned");
    expect(text(s, "robot-001", "stop_reason")).toBe("collision_stop");
    const handedOver = s.read("robot-001", "good_count");

    run(s, 4 * MINUTE);
    expect(text(s, "wash-001", "state_label")).toBe("starved");
    run(s, 8 * MINUTE);
    expect(text(s, "cnc-001", "state_label")).toBe("blocked");
    expect(s.read("robot-001", "good_count")).toBe(handedOver);
    expect(active(s, "robot-001", "collision_stop")).toBe(true);

    const downstreamBefore = s.read("robot-002", "good_count");
    expect(invokeMethod("robot-001", "ResetFault", {}, s.runtime).success).toBe(true);
    run(s, 10 * MINUTE);
    expect(text(s, "robot-001", "state_label")).not.toBe("down_unplanned");
    expect(s.read("robot-001", "good_count")).toBeGreaterThan(handedOver + 10);
    expect(text(s, "wash-001", "state_label")).not.toBe("starved");
    expect(s.read("robot-002", "good_count")).toBeGreaterThan(downstreamBefore);
    expect(s.errors).toEqual([]);
  });

  test("a stop on the packing arm backs inspection up into blocked", async () => {
    const s = await boot();
    run(s, 30 * MINUTE);
    s.runtime.triggerFault("robot-002", "collision_stop");
    // 5-part buffer at 45 s per part from the CNC rate
    run(s, 10 * MINUTE);
    expect(text(s, "robot-002", "state_label")).toBe("down_unplanned");
    expect(text(s, "test-001", "state_label")).toBe("blocked");
    expect(text(s, "robot-001", "state_label")).not.toBe("down_unplanned");
  });
});

describe("Smart factory: the robots' vacuum runs on shop air", () => {
  test("the receiver sums active machine loads and buffers a compressor valve leak until recharge", async () => {
    const s = await boot();
    const header = () => s.read("air-001", "header_pressure");
    expect(s.graph.getNode("air-001")?.memberDefs.get("header_pressure")?.unit).toBe("bar");
    expect(s.graph.getNode("air-001")?.memberDefs.get("machine_demand_cfm")?.unit).toBe("cfm");
    const consumers = ["robot-001", "press-001", "robot-002"];
    const peaks = [0, 0, 0];
    let demand = 0;
    s.scheduler.tick();
    const supply = new Set<number>();
    run(s, 20 * MINUTE - 1, () => {
      expect(s.read("air-001", "machine_demand_cfm")).toBeCloseTo(demand, 4);
      supply.add(s.read("air-001", "supply_flow"));
      demand = 0;
      for (const [i, id] of consumers.entries()) {
        const draw = s.read(id, "air_demand_cfm");
        peaks[i] = Math.max(peaks[i] ?? 0, draw);
        demand += draw;
      }
      expect(header()).toBeGreaterThan(7);
      expect(header()).toBeLessThan(9);
    });
    expect(peaks).toEqual([4, 12, 4]);
    expect(supply).toEqual(new Set([0, 20]));
    s.runtime.triggerFault("compressor-001", "valve_leak");
    run(s, 30);
    expect(header()).toBeGreaterThan(7);
    run(s, 190);
    expect(header()).toBeLessThan(6);
    for (const id of ["robot-001", "robot-002"]) {
      expect(s.read(id, "time_down_unplanned_s")).toBeGreaterThan(50);
    }
    run(s, 120);
    expect(header()).toBeGreaterThan(7);
    expect(s.errors).toEqual([]);
  });

  test("a burst header starves both arms' grippers: misgrips, station stops, then recovery", async () => {
    const s = await boot();
    run(s, 10 * MINUTE);
    const healthy: number[] = [];
    const quiet = { one: 0, two: 0 };
    let wasOne = false;
    let wasTwo = false;
    run(s, 10 * MINUTE, () => {
      for (const id of ["robot-001", "robot-002"]) {
        const v = s.read(id, "vacuum_level");
        if (v > 0) healthy.push(v);
      }
      const a = active(s, "robot-001", "gripper_misgrip");
      const b = active(s, "robot-002", "gripper_misgrip");
      if (a && !wasOne) quiet.one++;
      if (b && !wasTwo) quiet.two++;
      wasOne = a;
      wasTwo = b;
    });
    expect(Math.min(...healthy)).toBeGreaterThan(65);
    expect(healthy.reduce((x, y) => x + y, 0) / healthy.length).toBeGreaterThan(84);
    expect(quiet.one + quiet.two).toBeLessThanOrEqual(2);

    s.runtime.triggerFault("air-001", "header_leak");
    expect(invokeMethod("compressor-001", "Stop", {}, s.runtime).success).toBe(true);
    const held = new Map<string, number>();
    let clampLoss = false;
    let vacuumMin1 = 100;
    let vacuumMin2 = 100;
    run(s, 4 * MINUTE, () => {
      if (active(s, "press-001", "air_pressure_loss")) clampLoss = true;
      if (s.read("air-001", "header_pressure") < 5.5) {
        for (const id of ["robot-001", "robot-002"]) {
          if (!held.has(id) && active(s, id, "gripper_misgrip")) {
            held.set(id, s.read(id, "serial_seq"));
          }
        }
      }
      const v1 = s.read("robot-001", "vacuum_level");
      const v2 = s.read("robot-002", "vacuum_level");
      if (v1 > 0) vacuumMin1 = Math.min(vacuumMin1, v1);
      if (v2 > 0) vacuumMin2 = Math.min(vacuumMin2, v2);
    });
    expect(s.read("air-001", "header_pressure")).toBeLessThan(4);
    expect(clampLoss).toBe(true);
    const pressed = s.read("press-001", "good_count");
    expect(vacuumMin1).toBeLessThan(40);
    expect(vacuumMin2).toBeLessThan(40);
    expect(held.size).toBe(2);
    const progress = () => [...held.keys()].map((id) => s.read(id, "cycle_progress"));
    const stopped = progress();
    run(s, 10 * MINUTE, () => {
      expect(progress()).toEqual(stopped);
      for (const [id, serial] of held) {
        expect(active(s, id, "gripper_misgrip")).toBe(true);
        expect(s.read(id, "serial_seq")).toBe(serial);
      }
    });
    expect(text(s, "robot-001", "state_label")).toBe("down_unplanned");
    expect(text(s, "robot-001", "stop_reason")).toBe("gripper_misgrip");

    expect(invokeMethod("air-001", "ResetFault", {}, s.runtime).success).toBe(true);
    expect(invokeMethod("compressor-001", "Start", {}, s.runtime).success).toBe(true);
    run(s, 5 * MINUTE);
    expect(s.read("compressor-001", "header_pressure")).toBeGreaterThan(6.5);
    const recovered: number[] = [];
    run(s, 8 * MINUTE, () => {
      const v = s.read("robot-001", "vacuum_level");
      if (v > 0) recovered.push(v);
    });
    for (const [id, serial] of held) {
      expect(serial).toBeGreaterThan(0);
      expect(s.read(id, "last_serial_seq")).toBeGreaterThanOrEqual(serial);
    }
    expect(s.read("press-001", "good_count")).toBeGreaterThan(pressed);
    expect(recovered.length).toBeGreaterThan(30);
    expect(Math.min(...recovered)).toBeGreaterThan(65);
    expect(text(s, "robot-001", "state_label")).not.toBe("down_unplanned");
    expect(s.errors).toEqual([]);
  });
});

describe("Smart factory: the tote AMR", () => {
  test("the AMR waits for ten packed parts, then moves one tote in 200 s", async () => {
    const s = await boot();
    const amr = (key: string) => s.read("amr-001", key);
    for (let t = 0; t < 700 && s.read("robot-002", "good_count") < 10; t++) {
      s.scheduler.tick();
      expect(amr("moving_seconds")).toBe(0);
      expect(amr("battery_soc_pct")).toBe(80);
    }
    expect(s.read("robot-002", "good_count")).toBe(10);
    run(s, 199);
    expect(amr("cycle_time")).toBe(200);
    expect(amr("pick_count")).toBe(0);
    run(s, 2);
    expect(amr("pick_count")).toBe(1);
    expect(amr("battery_soc_pct")).toBeLessThan(80);
    expect(amr("battery_soc_pct")).toBeGreaterThan(79);
    expect(amr("cycle_time")).toBe(0);
    expect(s.graph.getNode("amr-001")?.members.has("state_label")).toBe(false);
  });

  test("cycle edits preserve delivered totes and fractional travel on the next dispatch", async () => {
    const s = await boot();
    const amr = (key: string) => s.read("amr-001", key);
    const setCycle = (seconds: number) => {
      expect(s.runtime.setParameter("amr-001", "nominal_cycle_s", seconds).success).toBe(true);
    };
    for (let t = 0; t < 900 && !amr("pick_count"); t++) s.scheduler.tick();
    expect(amr("pick_count")).toBe(1);
    setCycle(100);
    run(s, 2);
    expect(amr("pick_count")).toBe(1);
    expect(amr("cycle_time")).toBe(0);
    for (let t = 0; t < 600 && s.read("robot-002", "good_count") < 20; t++) s.scheduler.tick();
    expect(s.read("robot-002", "good_count")).toBe(20);
    run(s, 50);
    expect(amr("cycle_time")).toBe(100);
    setCycle(300);
    run(s, 149);
    expect(amr("pick_count")).toBe(1);
    run(s, 1);
    expect(amr("pick_count")).toBe(2);
  });
});
