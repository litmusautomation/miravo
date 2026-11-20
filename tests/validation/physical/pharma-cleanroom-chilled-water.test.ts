import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

/**
 * Template-level validation of the pharma-cleanroom chilled-water loop: chiller-001 and
 * chw-pump-001 are the duty pair, chiller-002 and chw-pump-002 the standby pair, and the 5,000 L
 * buffer sits on a closed loop. The pump holds the chiller's design flow (200 kW at 5.5 K is
 * 31.3 m3/h, 521 L/min), only the running chiller has water through it, and the buffer receives
 * what the pump returns and gives up what it draws, so its level holds under its high alarm.
 *
 * Run: bun test tests/validation/physical/pharma-cleanroom-chilled-water.test.ts
 */

const BUFFER = "chw-buffer-001";
const M3H_PER_LPS = 3.6;

async function boot(seed = 11) {
  const stack = await bootTemplate(builtinTemplatePath("pharma-cleanroom"), {
    seed,
    timeMultiplier: 1,
  });
  const run = (ticks: number): void => {
    for (let i = 0; i < ticks; i++) stack.scheduler.tick();
  };
  return { stack, run };
}

describe("Pharma cleanroom: chilled-water pumps", () => {
  test("the duty pump holds the chiller's design flow while the standby stands still", async () => {
    const { stack, run } = await boot();
    run(600);

    for (let t = 0; t < 3600; t++) {
      stack.scheduler.tick();
      // constant-flow duty pump: 31.3 m3/h (about 892 rpm of 60 m3/h at 1750), flow wander < 8 m3/h
      expect(stack.read("chw-pump-001", "speed_feedback")).toBeGreaterThan(800);
      expect(stack.read("chw-pump-001", "speed_feedback")).toBeLessThan(1000);
      expect(Math.abs(stack.read("chw-pump-001", "flow_rate") - 31.3)).toBeLessThan(8);
      expect(stack.read("chw-pump-002", "speed_feedback")).toBe(0);
      expect(stack.read("chw-pump-002", "flow_rate")).toBe(0);
    }
    // the pump moves what the duty chiller reports (L/min): 31.3 m3/h is 521 L/min
    expect(Math.abs(stack.read("chiller-001", "coolant_flow_rate") - 521)).toBeLessThan(120);
    expect(stack.errors).toEqual([]);
  });

  test("a tripped duty pump hands the flow to the standby", async () => {
    const { stack, run } = await boot();
    run(600);
    stack.runtime.triggerFault("chw-pump-001", "bearing_seizure");
    run(300);

    expect(stack.read("chw-pump-001", "speed_feedback")).toBeLessThan(50);
    expect(stack.read("chw-pump-002", "speed_feedback")).toBeGreaterThan(800);
    expect(Math.abs(stack.read("chw-pump-002", "flow_rate") - 31.3)).toBeLessThan(8);
    expect(stack.errors).toEqual([]);
  });
});

describe("Pharma cleanroom: chiller water flow", () => {
  test("only the unit that carries the load has water through it, at the rated design flow", async () => {
    const { stack, run } = await boot();
    run(300);
    expect(stack.read("chiller-001", "compressor_stage")).toBeGreaterThanOrEqual(1);
    expect(stack.read("chiller-001", "coolant_flow_rate")).toBeGreaterThan(400);
    expect(stack.read("chiller-001", "coolant_flow_rate")).toBeLessThan(600);
    expect(stack.read("chiller-002", "coolant_flow_rate")).toBe(0);

    stack.runtime.setMemberValue("chiller-001", "run_command", false);
    run(60);
    expect(stack.read("chiller-001", "coolant_flow_rate")).toBe(0);
    expect(stack.read("chiller-002", "coolant_flow_rate")).toBeGreaterThan(400);
    expect(stack.read("chiller-002", "coolant_flow_rate")).toBeLessThan(600);
    expect(stack.errors).toEqual([]);
  });
});

describe("Pharma cleanroom: buffer tank on the closed loop", () => {
  test("level holds near the make-up setpoint, under its high alarm, and flows match over 12 hours", async () => {
    const { stack, run } = await boot();
    run(600);

    let min = 100;
    let max = 0;
    let alarmed = false;
    for (let t = 0; t < 12 * 3600; t++) {
      stack.scheduler.tick();
      const level = stack.read(BUFFER, "level_percent");
      min = Math.min(min, level);
      max = Math.max(max, level);
      alarmed ||= stack.read(BUFFER, "level_switch_high_tag") > 0;
      if (t % 900 === 0) {
        const pumped =
          stack.read("chw-pump-001", "flow_rate") + stack.read("chw-pump-002", "flow_rate");
        expect(Math.abs(stack.read(BUFFER, "inflow_rate") * M3H_PER_LPS - pumped)).toBeLessThan(2);
        expect(Math.abs(stack.read(BUFFER, "outflow_rate") * M3H_PER_LPS - pumped)).toBeLessThan(2);
      }
    }
    expect(min).toBeGreaterThan(35);
    expect(max).toBeLessThan(65);
    expect(alarmed).toBe(false);
    expect(stack.errors).toEqual([]);
  });
});
