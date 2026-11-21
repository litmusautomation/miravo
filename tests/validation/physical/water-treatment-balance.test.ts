import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const RAW = { duty: "pump-001", standby: "pump-002" };
const DIST = { duty: "pump-005", standby: "pump-006" };
const SLUDGE = "pump-004";
const RAW_TANK = "tank-001";
const CLARIFIER = "tank-002";
const CLEAR_WELL = "tank-003";
const M3H_PER_LPS = 3.6;

async function boot() {
  const stack = await bootTemplate(builtinTemplatePath("water-treatment"), {
    seed: 11,
    timeMultiplier: 1,
  });
  const run = (ticks: number): void => {
    for (let i = 0; i < ticks; i++) stack.scheduler.tick();
  };
  return { stack, run };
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

  test("a tripped duty pump hands the duty to its standby", async () => {
    const { stack, run } = await boot();
    run(600);
    stack.runtime.triggerFault(DIST.duty, "bearing_seizure");
    run(300);

    expect(stack.read(DIST.duty, "speed_feedback")).toBeLessThan(50);
    expect(stack.read(DIST.standby, "speed_feedback")).toBeGreaterThan(500);
    expect(stack.read(DIST.standby, "flow_rate")).toBeGreaterThan(40);
    expect(stack.errors).toEqual([]);
  });
});

describe("Water treatment: water balance", () => {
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
    expect(
      Math.abs(stack.read(RAW_TANK, "outflow_rate") - stack.read(CLARIFIER, "inflow_rate")),
    ).toBeLessThan(2);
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
