import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

async function boot() {
  const stack = await bootTemplate(builtinTemplatePath("pharma-cleanroom"), {
    seed: 11,
    timeMultiplier: 1,
  });
  const run = (ticks: number): void => {
    for (let i = 0; i < ticks; i++) stack.scheduler.tick();
  };
  return { stack, run };
}

describe("Pharma cleanroom: chiller duty/standby", () => {
  test("duty carries the load while the standby idles with compressors off", async () => {
    const { stack, run } = await boot();
    run(300);

    expect(stack.read("chiller-001", "compressor_stage")).toBeGreaterThanOrEqual(1);
    expect(stack.read("chiller-001", "cooling_load_kw")).toBeGreaterThan(60);
    expect(stack.read("chiller-001", "cooling_load_kw")).toBeLessThan(140);
    expect(stack.read("chiller-002", "compressor_stage")).toBe(0);
    expect(stack.read("chiller-002", "cooling_load_kw")).toBe(0);
    expect(stack.read("chiller-002", "power_draw")).toBeLessThan(1.5);
    expect(Math.abs(stack.read("chiller-002", "supply_temp") - 25)).toBeLessThan(1);
    expect(stack.read("zone-b-001", "coil_service_pu")).toBeCloseTo(1, 2);
    expect(stack.errors).toEqual([]);
  });

  test("duty stop starts the standby within seconds; duty restart returns it to idle", async () => {
    const { stack, run } = await boot();
    run(300);
    const dutyLoadBefore = stack.read("chiller-001", "cooling_load_kw");
    const initialTemp = stack.read("zone-b-001", "room_temperature");

    stack.runtime.setMemberValue("chiller-001", "run_command", false);
    run(10);
    expect(stack.read("chiller-001", "compressor_stage")).toBe(0);
    expect(stack.read("chiller-002", "compressor_stage")).toBeGreaterThanOrEqual(1);
    expect(stack.read("chiller-002", "supply_temp")).toBeGreaterThan(20);
    expect(stack.read("zone-b-001", "coil_service_pu")).toBe(0);
    run(120);
    expect(stack.read("chiller-002", "supply_temp")).toBeWithin(9, 13);
    expect(stack.read("zone-b-001", "coil_service_pu")).toBeWithin(0.5, 0.9);
    expect(stack.read("zone-b-001", "room_temperature")).toBeGreaterThan(initialTemp + 0.6);
    expect(stack.read("zone-b-001", "air_changes_per_hour")).toBeWithin(48, 52);
    expect(Math.abs(stack.read("chiller-002", "cooling_load_kw") - dutyLoadBefore)).toBeLessThan(
      15,
    );
    expect(stack.read("chiller-002", "power_draw")).toBeGreaterThan(10);
    run(320);
    expect(stack.read("zone-b-001", "coil_service_pu")).toBeCloseTo(1, 2);
    expect(Math.abs(stack.read("chiller-002", "supply_temp") - 6.5)).toBeLessThan(1.5);

    stack.runtime.setMemberValue("chiller-001", "run_command", true);
    run(30);
    expect(stack.read("chiller-001", "compressor_stage")).toBeGreaterThanOrEqual(1);
    expect(stack.read("chiller-002", "compressor_stage")).toBe(0);
    expect(stack.errors).toEqual([]);
  });

  test("duty compressor_failure fault hands the load to the standby while the duty supply warms", async () => {
    const { stack, run } = await boot();
    run(300);
    expect(stack.read("chiller-002", "compressor_stage")).toBe(0);
    stack.runtime.triggerFault("chiller-001", "compressor_failure");
    run(120);

    expect(stack.read("chiller-001", "compressor_stage")).toBe(0);
    expect(stack.read("chiller-001", "supply_temp")).toBeGreaterThan(8);
    expect(stack.read("chiller-002", "compressor_stage")).toBeGreaterThanOrEqual(1);
    expect(stack.read("chiller-002", "cooling_load_kw")).toBeGreaterThan(60);
    expect(stack.read("chiller-002", "supply_temp")).toBeWithin(9, 13);
    expect(stack.read("zone-b-001", "coil_service_pu")).toBeWithin(0.5, 0.9);
    run(165);
    expect(Math.abs(stack.read("chiller-002", "supply_temp") - 6.5)).toBeLessThan(1.5);
    expect(stack.errors).toEqual([]);
  });
});
