import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { loadTemplate } from "../../../packages/core/src/config-loader.ts";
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

const robots = ["robot-transfer", "robot-pack"];
const consumers = [...robots, "press-op40"];
const detroit = { seed: 1001, timeMultiplier: 1 };

describe("Litmus demo: Detroit shop air", () => {
  test("each pneumatic consumer draws down the internal header relative to an unbound compressor", async () => {
    const template = await loadTemplate(DEMO_TEMPLATE);
    const path = resolve(tmpdir(), `${crypto.randomUUID()}.miravo.yaml`);
    const s = await bootTemplate(DEMO_TEMPLATE, detroit);
    await Bun.write(
      path,
      JSON.stringify(template, (key, value) => (key === "demand_cfm" ? undefined : value)),
    );
    const idle = await bootTemplate(path, {
      ...detroit,
      modelDirs: [dirname(DEMO_TEMPLATE)],
    }).finally(() => Bun.file(path).delete());
    const draws = new Set<string>();
    for (let t = 0; t < 320 && draws.size < consumers.length; t++) {
      const active = consumers.filter((id) => s.read(id, "air_demand_cfm") > 0);
      s.scheduler.tick();
      idle.scheduler.tick();
      if (active.length !== 1 || !active[0] || draws.has(active[0])) continue;
      if (
        s.read("compressor-001", "compressor_load_tag") !==
        idle.read("compressor-001", "compressor_load_tag")
      )
        continue;
      const target = (stack: TemplateStack) =>
        stack.read("compressor-001", "header_pressure_target");
      expect(target(idle) - target(s)).toBeGreaterThan(0.02);
      expect(target(idle) - target(s)).toBeLessThan(0.25);
      draws.add(active[0]);
    }
    expect(draws).toEqual(new Set(consumers));

    idle.runtime.triggerFault("compressor-001", "valve_leak");
    run(idle, 240);
    expect(idle.read("compressor-001", "header_pressure")).toBeLessThan(4.5);
    idle.scheduler.tick();
    expect(idle.read("compressor-001", "header_pressure")).toBeGreaterThan(7.5);
    expect([...s.errors, ...idle.errors]).toEqual([]);
  });

  test("lowering the live pressure band unloads the compressor without dumping the receiver", async () => {
    const s = await bootTemplate(DEMO_TEMPLATE, detroit);
    const header = () => s.read("compressor-001", "header_pressure");
    run(s, 2);
    const before = header();
    const changed = invokeMethod(
      "compressor-001",
      "SetPressureBand",
      { load_pressure_bar: 5.5, unload_pressure_bar: 6.5 },
      s.runtime,
    );
    expect(changed.success).toBe(true);
    run(s, 5, () => {
      expect(s.read("compressor-001", "compressor_load_tag")).toBe(0);
      expect(header()).toBeGreaterThan(before - 0.5);
    });
    expect(header()).toBeLessThan(before);
    expect(s.errors).toEqual([]);
  });

  test("valve_leak drops the header, press-op40 loses clamping and goes down, the robots lose vacuum, then the line recovers", async () => {
    const s = await bootTemplate(DEMO_TEMPLATE, detroit);
    const header = () => s.read("compressor-001", "header_pressure");
    const running = (id: string) => text(s, id, "state_label") === "running";
    const fault = (id: string) => (id === "press-op40" ? "air_pressure_loss" : "gripper_misgrip");
    const stopped = (id: string) => s.graph.getNode(id)?.activeFaults.has(fault(id));
    const gripping = new Set<string>();
    function checkHealthy() {
      expect(header()).toBeGreaterThan(6.5);
      for (const id of consumers) expect(stopped(id)).toBe(false);
      for (const robot of robots) {
        if (s.read(robot, "air_demand_cfm") <= 0) continue;
        expect(s.read(robot, "vacuum_level")).toBeGreaterThan(75.5);
        gripping.add(robot);
      }
    }
    const ready = () =>
      s.read("robot-pack", "good_count") > 0 &&
      running("press-op40") &&
      running("conveyor-inspect");
    for (let t = 0; t < 600 && !ready(); t++) run(s, 1, checkHealthy);
    expect(ready()).toBe(true);
    expect(s.read("press-op40", "good_count")).toBeGreaterThanOrEqual(1);
    expect(gripping).toEqual(new Set(robots));

    s.runtime.triggerFault("compressor-001", "valve_leak");
    let headerMin = Number.POSITIVE_INFINITY;
    let clampMin = Number.POSITIVE_INFINITY;
    const vacuumMin = new Map(robots.map((id) => [id, Number.POSITIVE_INFINITY]));
    const halted = new Map<string, number>();
    function checkLeak() {
      for (const id of consumers) {
        if (!halted.has(id) && stopped(id)) {
          expect(headerMin).toBeLessThan(6.5);
          halted.set(id, s.read(id, "good_count"));
        }
        if (halted.has(id)) {
          expect(text(s, id, "state_label")).toBe("down_unplanned");
          expect(text(s, id, "active_fault_code")).toBe(fault(id));
          expect(s.read(id, "good_count")).toBe(halted.get(id));
        }
      }
      headerMin = Math.min(headerMin, header());
      const clamp = s.read("press-op40", "clamp_pressure");
      if (clamp > 0) clampMin = Math.min(clampMin, clamp);
      for (const [robot, min] of vacuumMin) {
        const vacuum = s.read(robot, "vacuum_level");
        if (s.read(robot, "air_demand_cfm") > 0) vacuumMin.set(robot, Math.min(min, vacuum));
      }
    }
    run(s, FAULT_TICKS, checkLeak);
    expect(halted.size).toBe(consumers.length);

    // header 8.5 bar x 0.4 -> ~3.4 bar; clamp follows it down through the regulator drop
    expect(headerMin).toBeLessThan(4.5);
    expect(clampMin).toBeLessThan(3);
    expect(clampMin).toBeGreaterThan(0);
    expect(stopped("press-op40")).toBe(true);
    for (const min of vacuumMin.values()) {
      expect(min).toBeGreaterThan(0);
      expect(min).toBeLessThan(75.5);
    }

    const leakSeconds = 240;
    run(s, leakSeconds - FAULT_TICKS - 1, () => {
      expect(header()).toBeLessThan(4.5);
      checkLeak();
    });
    const released = new Set<string>();
    let previous = header();
    for (let t = 0; t <= 60 && released.size < consumers.length; t++) {
      s.scheduler.tick();
      if (t === 1) {
        expect(text(s, "compressor-001", "fault_active")).toBe("false");
        expect(header()).toBeLessThan(4.5);
      }
      if (t > 0 && previous < 7.5) {
        expect(header()).toBeGreaterThan(previous);
        expect(header() - previous).toBeLessThan(0.9);
      }
      previous = header();
      for (const id of consumers) {
        if (stopped(id)) {
          expect(released.has(id)).toBe(false);
          if (robots.includes(id)) expect(t).toBeLessThan(25);
        } else {
          expect(header()).toBeGreaterThan(6.5);
          released.add(id);
        }
      }
    }
    expect(running("press-op40")).toBe(true);
    gripping.clear();
    checkHealthy();
    const goodRecovered = s.read("press-op40", "good_count");
    run(s, 120, checkHealthy);
    expect(s.read("press-op40", "good_count")).toBeGreaterThan(goodRecovered);
    for (const [id, count] of halted) expect(s.read(id, "good_count")).toBeGreaterThan(count);
    expect(gripping).toEqual(new Set(robots));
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
