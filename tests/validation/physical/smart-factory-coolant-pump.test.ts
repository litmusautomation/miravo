import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const M3H_PER_LPM = 0.06;

describe("Smart factory: coolant pump", () => {
  test("the pump holds the chiller's coolant flow", async () => {
    const stack = await bootTemplate(builtinTemplatePath("smart-factory"), {
      seed: 7,
      timeMultiplier: 1,
    });
    for (let t = 0; t < 600; t++) stack.scheduler.tick();

    for (let t = 0; t < 3600; t++) {
      stack.scheduler.tick();
      const loop = stack.read("chiller-001", "coolant_flow_rate") * M3H_PER_LPM;
      expect(loop).toBeGreaterThan(4.5);
      expect(loop).toBeLessThan(6.5);
      expect(Math.abs(stack.read("smart-factory-pump-001", "flow_rate") - loop)).toBeLessThan(1.5);
      expect(stack.read("smart-factory-pump-001", "speed_feedback")).toBeGreaterThan(800);
    }
  });
});
