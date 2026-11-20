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
  test("a compressor leak starves both arms' grippers: misgrips, station stops, then recovery", async () => {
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

    s.runtime.triggerFault("compressor-001", "valve_leak");
    let one = 0;
    let two = 0;
    wasOne = false;
    wasTwo = false;
    let vacuumMin1 = 100;
    let vacuumMin2 = 100;
    run(s, 4 * MINUTE, () => {
      const a = active(s, "robot-001", "gripper_misgrip");
      const b = active(s, "robot-002", "gripper_misgrip");
      if (a && !wasOne) one++;
      if (b && !wasTwo) two++;
      wasOne = a;
      wasTwo = b;
      const v1 = s.read("robot-001", "vacuum_level");
      const v2 = s.read("robot-002", "vacuum_level");
      if (v1 > 0) vacuumMin1 = Math.min(vacuumMin1, v1);
      if (v2 > 0) vacuumMin2 = Math.min(vacuumMin2, v2);
    });
    // header ~3.4 bar -> inlet 1.9 bar -> about 30 % vacuum
    expect(vacuumMin1).toBeLessThan(40);
    expect(vacuumMin2).toBeLessThan(40);
    expect(one).toBeGreaterThanOrEqual(5);
    expect(two).toBeGreaterThanOrEqual(5);
    expect(text(s, "robot-001", "state_label")).toBe("down_unplanned");
    expect(text(s, "robot-001", "stop_reason")).toBe("gripper_misgrip");

    // 240 s leak + ~45 s header recovery + the last 25 s stop
    run(s, 5 * MINUTE);
    expect(s.read("compressor-001", "header_pressure")).toBeGreaterThan(6.5);
    const recovered: number[] = [];
    run(s, 8 * MINUTE, () => {
      const v = s.read("robot-001", "vacuum_level");
      if (v > 0) recovered.push(v);
    });
    expect(recovered.length).toBeGreaterThan(30);
    expect(Math.min(...recovered)).toBeGreaterThan(65);
    expect(text(s, "robot-001", "state_label")).not.toBe("down_unplanned");
    expect(s.errors).toEqual([]);
  });
});

describe("Smart factory: the tote AMR", () => {
  test("amr-001 is a mobile robot on a charge cycle, outside the line", async () => {
    const s = await boot();
    run(s, 2 * 3600);
    const soc = s.read("amr-001", "battery_soc_pct");
    expect(soc).toBeGreaterThan(63);
    expect(soc).toBeLessThan(71);
    expect(s.read("amr-001", "cycle_time")).toBeGreaterThan(150);
    expect(s.graph.getNode("amr-001")?.members.has("state_label")).toBe(false);
  });
});
