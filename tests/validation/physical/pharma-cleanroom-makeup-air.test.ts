import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const ZONES = ["zone-b-001", "zone-c-001", "zone-d-001", "gowning-001"] as const;
const FED_BY: Record<string, readonly string[]> = {
  "makeup-air-001": ["zone-b-001", "zone-c-001"],
  "makeup-air-002": ["zone-d-001", "gowning-001"],
};

async function run(unit: string, injectFault: boolean): Promise<Record<string, number[]>> {
  const stack = await bootTemplate(builtinTemplatePath("pharma-cleanroom"), {
    seed: 5,
    timeMultiplier: 10,
  });
  for (let i = 0; i < 400; i++) stack.scheduler.tick();
  if (injectFault) stack.runtime.triggerFault(unit, "compressor_failure");
  const series: Record<string, number[]> = { rtu: [] };
  for (const zone of ZONES) series[zone] = [];
  for (let i = 0; i < 200; i++) {
    stack.scheduler.tick();
    series["rtu"]?.push(stack.read(unit, "supply_air_temp"));
    for (const zone of ZONES) series[zone]?.push(stack.read(zone, "room_temperature"));
  }
  expect(stack.errors).toEqual([]);
  return series;
}

describe("Pharma cleanroom: each make-up unit's supply temperature reaches its own rooms", () => {
  for (const [unit, fed] of Object.entries(FED_BY)) {
    test(`${unit} compressor failure warms ${fed.join(" and ")} by a few tenths of a kelvin and leaves the others alone`, async () => {
      const faulted = await run(unit, true);
      const healthy = await run(unit, false);
      const peak = (key: string): number =>
        Math.max(...(faulted[key] ?? []).map((v, i) => v - (healthy[key]?.[i] ?? 0)));

      expect(peak("rtu")).toBeGreaterThan(8);
      for (const zone of ZONES) {
        if (fed.includes(zone)) {
          // 0.03 K/K coupling through a 300 s lag: the peak stays well under 1 K
          expect(peak(zone), zone).toBeGreaterThan(0.1);
          expect(peak(zone), zone).toBeLessThan(0.6);
        } else {
          expect(Math.abs(peak(zone)), zone).toBeLessThan(0.001);
        }
      }
    });
  }
});
