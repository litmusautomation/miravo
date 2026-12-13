import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath, type TemplateStack } from "../template-stack.ts";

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
    expect(healthyVacuumMin).toBeFinite();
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
  test("a valve leak with the drain stuck open drops receiver pressure, stops the press and starves test until recharge", async () => {
    const s = await bootTemplate(builtinTemplatePath("smart-factory"), {
      seed: 20261004,
      timeMultiplier: 1,
    });
    const running = () => text(s, "press-001", "state_label") === "running";
    const tested = () => s.read("test-001", "good_count");
    for (let i = 0; i < 300 && !(tested() > 0 && running()); i++) s.scheduler.tick();
    expect(tested()).toBeGreaterThan(0);
    expect(s.read("air-001", "header_pressure")).toBeGreaterThan(7);
    expect(text(s, "press-001", "state_label")).toBe("running");
    const goodBefore = s.read("press-001", "good_count");
    expect(goodBefore).toBeGreaterThanOrEqual(1);

    s.runtime.triggerFault("compressor-001", "valve_leak");
    s.runtime.triggerFault("air-001", "receiver_drain_stuck");
    const onsetAndTransfer = 31;
    run(s, onsetAndTransfer);
    expect(s.read("air-001", "supply_flow")).toBe(0);
    expect(s.read("air-001", "receiver_pressure")).toBeGreaterThan(7);
    expect(running()).toBe(true);
    run(s, FAULT_TICKS - onsetAndTransfer);
    expect(s.read("air-001", "receiver_pressure")).toBeLessThan(4.5);
    expect(s.read("air-001", "header_pressure")).toBeLessThan(4);
    expect(s.read("compressor-001", "header_pressure")).toBeLessThan(4);
    expect(s.read("air-001", "supply_flow")).toBe(0);
    expect(s.read("press-001", "clamp_pressure")).toBeGreaterThan(0);
    expect(s.read("press-001", "clamp_pressure")).toBeLessThan(3);
    expect(s.graph.getNode("press-001")?.activeFaults.has("air_pressure_loss")).toBe(true);
    expect(text(s, "press-001", "state_label")).toBe("down_unplanned");
    const goodDown = s.read("press-001", "good_count");
    expect(goodDown).toBeLessThanOrEqual(goodBefore + 2);
    const testedDown = tested();
    run(s, 60);
    expect(s.read("press-001", "good_count")).toBe(goodDown);
    expect(tested()).toBe(testedDown);
    expect(text(s, "test-001", "state_label")).toBe("starved");

    expect(invokeMethod("air-001", "ResetFault", {}, s.runtime).success).toBe(true);
    for (let i = 0; i < 330 && !running(); i++) s.scheduler.tick();
    expect(s.read("air-001", "header_pressure")).toBeGreaterThan(4.5);
    expect(s.graph.getNode("press-001")?.activeFaults.has("air_pressure_loss")).toBe(false);
    expect(running()).toBe(true);
    const goodRecovered = s.read("press-001", "good_count");
    run(s, 90);
    expect(s.read("press-001", "good_count")).toBeGreaterThan(goodRecovered);
    expect(tested()).toBeGreaterThan(testedDown);
    expect(s.read("air-001", "header_pressure")).toBeGreaterThan(7);
    expect(s.errors).toEqual([]);
  });
});
