import { describe, expect, test } from "bun:test";
import type { PlanEntry } from "../src/lib/integration-api";
import { countPlanChanges, foldPlanEntries } from "../src/lib/integration-plan-summary";

function entry(
  action: PlanEntry["action"],
  resourceType: PlanEntry["resourceType"],
  name: string,
  detail?: string,
): PlanEntry {
  return { action, resourceType, name, ...(detail ? { detail } : {}) };
}

describe("foldPlanEntries", () => {
  test("a device binding folds into the twin instance it binds", () => {
    const rows = foldPlanEntries([
      entry("create", "device", "cnc_001"),
      entry("create", "model", "CNC"),
      entry("create", "asset", "cnc-001"),
      entry("create", "param-sync", "cnc-001", "device=cnc_001"),
    ]);
    expect(rows.map((r) => [r.resourceType, r.name, r.action])).toEqual([
      ["device", "cnc_001", "create"],
      ["model", "CNC", "create"],
      ["asset", "cnc-001", "create"],
    ]);
    expect(rows[2]?.boundDevice).toBe("cnc_001");
  });

  test("an unchanged instance whose binding changes shows as an update", () => {
    const [row] = foldPlanEntries([
      entry("noop", "asset", "pump-001", "(unchanged)"),
      entry("update", "param-sync", "pump-001", "device=pump_002"),
    ]);
    expect(row).toMatchObject({
      action: "update",
      note: "device binding changes",
      boundDevice: "pump_002",
    });
  });

  test("bare unchanged markers are dropped and real notes unwrapped", () => {
    const rows = foldPlanEntries([
      entry("noop", "device", "cnc_001", "(unchanged)"),
      entry("noop", "model", "CNC", "(exists; cleanup and re-apply to change schema)"),
    ]);
    expect(rows.map((r) => r.note)).toEqual([
      undefined,
      "exists; cleanup and re-apply to change schema",
    ]);
  });
});

describe("countPlanChanges", () => {
  test("counts folded rows that change the target, not bindings, noops or skips", () => {
    expect(
      countPlanChanges([
        entry("create", "asset", "cnc-001"),
        entry("create", "param-sync", "cnc-001", "device=cnc_001"),
        entry("delete", "device", "old_001"),
        entry("noop", "model", "CNC", "(unchanged)"),
        entry("blocked", "model", "OVEN"),
      ]),
    ).toBe(2);
  });
});
