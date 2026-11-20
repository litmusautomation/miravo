import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { TemplateStack } from "../template-stack.ts";
import { bootTemplate } from "../template-stack.ts";

/**
 * The Litmus Edge demo claims "a compressor failure drops air pressure, the press loses
 * clamping, the line stops". This validates that chain on the real AcmePrecision Detroit
 * template: the press and both robots bind supply_air_pressure to compressor-001's
 * header_pressure, and the press model stops its station when clamp pressure collapses.
 *
 * Run: bun test tests/validation/physical/litmus-demo-air-supply.test.ts
 */

const DEMO_TEMPLATE = resolve(
  import.meta.dir,
  "../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
);
const FAULT_TICKS = 130;

function text(s: TemplateStack, id: string, member: string): string {
  return String(s.graph.getNode(id)?.members.get(member)?.value);
}

function run(s: TemplateStack, ticks: number, each?: () => void): void {
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    each?.();
  }
}

describe("Litmus demo: compressor fault stops the Detroit press", () => {
  test("valve_leak drops the header, press-op40 loses clamping and goes down, the robots lose vacuum, then the line recovers", async () => {
    const s = await bootTemplate(DEMO_TEMPLATE, { seed: 1001, timeMultiplier: 1 });
    let healthyHeaderMin = Number.POSITIVE_INFINITY;
    let healthyVacuumMin = Number.POSITIVE_INFINITY;
    run(s, 180, () => {
      healthyHeaderMin = Math.min(healthyHeaderMin, s.read("compressor-001", "header_pressure"));
      expect(s.graph.getNode("press-op40")?.activeFaults.has("air_pressure_loss")).toBe(false);
    });
    run(s, 60, () => {
      for (const robot of ["robot-transfer", "robot-pack"]) {
        const vacuum = s.read(robot, "vacuum_level");
        if (vacuum > 0) healthyVacuumMin = Math.min(healthyVacuumMin, vacuum);
      }
    });
    expect(healthyHeaderMin).toBeGreaterThan(6.5);
    expect(text(s, "press-op40", "state_label")).toBe("running");
    expect(s.read("press-op40", "good_count")).toBeGreaterThanOrEqual(1);
    expect(healthyVacuumMin).toBeGreaterThan(75.5);

    s.runtime.triggerFault("compressor-001", "valve_leak");
    let headerMin = Number.POSITIVE_INFINITY;
    let clampMin = Number.POSITIVE_INFINITY;
    const vacuumMin = new Map([
      ["robot-transfer", Number.POSITIVE_INFINITY],
      ["robot-pack", Number.POSITIVE_INFINITY],
    ]);
    run(s, FAULT_TICKS, () => {
      headerMin = Math.min(headerMin, s.read("compressor-001", "header_pressure"));
      const clamp = s.read("press-op40", "clamp_pressure");
      if (clamp > 0) clampMin = Math.min(clampMin, clamp);
      for (const [robot, min] of vacuumMin) {
        const vacuum = s.read(robot, "vacuum_level");
        if (vacuum > 0) vacuumMin.set(robot, Math.min(min, vacuum));
      }
    });

    // header 8.5 bar x 0.4 -> ~3.4 bar; clamp follows it down through the regulator drop
    expect(headerMin).toBeLessThan(4.5);
    expect(clampMin).toBeLessThan(3);
    expect(s.graph.getNode("press-op40")?.activeFaults.has("air_pressure_loss")).toBe(true);
    expect(text(s, "press-op40", "state_label")).toBe("down_unplanned");
    expect(text(s, "press-op40", "active_fault_code")).toBe("air_pressure_loss");
    for (const min of vacuumMin.values()) {
      expect(min).toBeGreaterThan(0);
      expect(min).toBeLessThan(75.5);
    }

    // 240 s fault, ~45 s header recovery, 60 s press inhibit
    run(s, 330);
    expect(s.read("compressor-001", "header_pressure")).toBeGreaterThan(6.5);
    expect(s.graph.getNode("press-op40")?.activeFaults.has("air_pressure_loss")).toBe(false);
    expect(text(s, "press-op40", "state_label")).toBe("running");
    const goodRecovered = s.read("press-op40", "good_count");
    run(s, 120);
    expect(s.read("press-op40", "good_count")).toBeGreaterThan(goodRecovered);
    for (const robot of ["robot-transfer", "robot-pack"]) {
      expect(s.read(robot, "vacuum_level")).toBeGreaterThan(75.5);
    }
    expect(s.errors).toEqual([]);
  });
});

describe("Smart factory: compressor fault stops the press", () => {
  test("valve_leak on compressor-001 takes press-001 down, starves the test station, then it recovers", async () => {
    const s = await bootTemplate(
      resolve(
        import.meta.dir,
        "../../../packages/content/templates/smart-factory/smart-factory.miravo.yaml",
      ),
      { seed: 20261004, timeMultiplier: 1 },
    );
    run(s, 150);
    expect(text(s, "press-001", "state_label")).toBe("running");
    const goodBefore = s.read("press-001", "good_count");
    expect(goodBefore).toBeGreaterThanOrEqual(1);

    s.runtime.triggerFault("compressor-001", "valve_leak");
    let headerMin = Number.POSITIVE_INFINITY;
    run(s, FAULT_TICKS, () => {
      headerMin = Math.min(headerMin, s.read("compressor-001", "header_pressure"));
    });
    expect(headerMin).toBeLessThan(4);
    expect(s.graph.getNode("press-001")?.activeFaults.has("air_pressure_loss")).toBe(true);
    expect(text(s, "press-001", "state_label")).toBe("down_unplanned");
    const goodDown = s.read("press-001", "good_count");
    expect(goodDown).toBeLessThanOrEqual(goodBefore + 2);
    run(s, 60);
    expect(s.read("press-001", "good_count")).toBe(goodDown);
    expect(text(s, "test-001", "state_label")).toBe("starved");

    // 240 s fault, ~45 s header recovery, 60 s press inhibit
    run(s, 330);
    expect(text(s, "press-001", "state_label")).toBe("running");
    const goodRecovered = s.read("press-001", "good_count");
    run(s, 90);
    expect(s.read("press-001", "good_count")).toBeGreaterThan(goodRecovered);
    expect(s.errors).toEqual([]);
  });
});
