import { expect, test } from "bun:test";
import type { TemplateStack } from "../template-stack.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const stations = ["cnc-001", "robot-001", "wash-001", "press-001", "test-001", "robot-002"];
const cycles = [45, 18, 30, 35, 25, 12];
const cnc = "cnc-001";
const marker = "test-001";
const packer = "robot-002";

function text(s: TemplateStack, id: string, key: string) {
  return String(s.graph.getNode(id)?.members.get(key)?.value);
}

interface Step {
  station: string;
  started: number;
  finished: number;
  handedOff: number;
  disposition: string;
}

function checkPack(s: TemplateStack, seq: number) {
  const history: Step[] = JSON.parse(text(s, packer, "last_serial_history"));
  expect(history.map((step) => step.station)).toEqual(stations);
  for (const [index, step] of history.entries()) {
    expect(step.started).toBeGreaterThanOrEqual(history[index - 1]?.handedOff ?? 0);
    expect(step.finished - step.started).toBeGreaterThanOrEqual((cycles[index] ?? 0) - 1e-6);
    expect(step.handedOff).toBeGreaterThanOrEqual(step.finished);
    expect(step.disposition).toBe("good");
  }
  expect(text(s, packer, "last_serial_id")).toBe(`${text(s, cnc, "run_id")}:${seq}`);
  expect(s.read(packer, "last_serial_lot_seq")).toBe(seq <= 500 ? 1 : 2);
  expect(text(s, packer, "last_serial_product_code")).toBe(seq <= 500 ? "hub-a" : "hub-b");
}

function checkDrainedLot(s: TemplateStack, elapsed: number) {
  const r = s.read;
  let incoming = 500;
  for (const [index, id] of stations.entries()) {
    expect(r(id, "scheduled_time_s")).toBeCloseTo(elapsed - 900, 4);
    expect(r(id, "ideal_cycle_time")).toBe(cycles[index]);
    expect(r(id, "actual_cycle_time")).toBeGreaterThanOrEqual(r(id, "ideal_cycle_time"));
    const total = r(id, "good_count") + r(id, "scrap_count");
    expect(total).toBe(incoming);
    incoming = r(id, "good_count");
    const performance = (total * r(id, "ideal_cycle_time")) / r(id, "time_running_s");
    expect(performance).toBeGreaterThan(0.95);
    expect(performance).toBeLessThanOrEqual(1);
    if (id !== cnc) expect(r(id, "time_down_planned_s")).toBeCloseTo(900, 4);
  }
}

test("cold start: one press stroke and one accepted mark precede the first box", async () => {
  const s = await bootTemplate(builtinTemplatePath("smart-factory"), {
    seed: 11,
    timeMultiplier: 1,
  });
  let elapsed = 0;
  const phases: number[] = [];
  const speeds = new Set<number>();
  while (elapsed < 240 && !s.read(packer, "good_count")) {
    s.scheduler.tick();
    elapsed++;
    if (!s.read("press-001", "good_count")) {
      const phase = s.read("press-001", "press_phase");
      if (phase !== phases.at(-1)) phases.push(phase);
    }
    if (s.read(cnc, "serial_seq") === 1 && elapsed > 1)
      speeds.add(s.read(cnc, "spindle_speed_setpoint"));
  }
  expect(speeds).toEqual(new Set([8000, 10500]));
  expect(phases).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(elapsed).toBeGreaterThanOrEqual(165);
  expect(elapsed).toBeLessThan(200);
  checkPack(s, 1);
  expect(s.read(marker, "mark_count")).toBe(1);
  expect(text(s, packer, "last_serial_id")).toBe(text(s, marker, "last_serial_id"));
});

test("500 attempts include rejects; the line drains through CNC setup with per-piece OEE and traceability", async () => {
  const s = await bootTemplate(builtinTemplatePath("smart-factory"), {
    seed: 11,
    timeMultiplier: 1,
  });
  const r = s.read;
  const packed = new Set<number>();
  const scrapped = new Set<number>();
  const marked = new Set<number>();
  const held = new Map<string, number>();
  const rejects = new Map<string, number>();
  let setup = 0;
  let firstLot = "";
  let packsBeforeSetup = 0;
  let lastMark = 0;
  const arms = ["robot-001", packer];
  const previousPicks = new Map<string, number>();
  const speeds = new Set<number>();
  for (let t = 1; t <= 27000; t++) {
    s.scheduler.tick();
    for (const id of stations) {
      const count = r(id, "scrap_count");
      if (count > (rejects.get(id) ?? 0)) {
        const serial = held.get(id) ?? 0;
        expect(serial).toBeGreaterThan(0);
        expect(packed.has(serial)).toBe(false);
        scrapped.add(serial);
        rejects.set(id, count);
      }
      held.set(id, r(id, "serial_seq"));
    }
    for (const id of arms) {
      expect(r(id, "pick_count")).toBe(previousPicks.get(id) ?? 0);
      previousPicks.set(id, r(id, "good_count"));
    }
    const mark = r(marker, "marked_serial_seq");
    expect(mark).toBe(lastMark);
    lastMark = r(marker, "last_serial_seq");
    if (mark) marked.add(mark);
    expect(r(marker, "mark_count")).toBe(marked.size);
    if (r(packer, "good_count") > packed.size) {
      const seq = r(packer, "last_serial_seq");
      expect(marked.has(seq)).toBe(true);
      expect(scrapped.has(seq)).toBe(false);
      checkPack(s, seq);
      packed.add(seq);
      expect(packed.size).toBe(r(packer, "good_count"));
      const lot = text(s, packer, "last_serial_lot_id");
      if (seq <= 500) {
        firstLot ||= lot;
        expect(lot).toBe(firstLot);
      } else {
        expect(lot).not.toBe(firstLot);
        break;
      }
    }
    if (text(s, cnc, "stop_reason") === "changeover") {
      if (!setup) packsBeforeSetup = packed.size;
      setup++;
      expect(r(cnc, "good_count") + r(cnc, "scrap_count")).toBe(500);
      expect(text(s, cnc, "state_label")).toBe("down_planned");
      if (setup === 600) {
        expect(r("pump-001", "flow_rate")).toBe(0);
        expect(r("chiller-001", "cooling_load_kw")).toBe(0);
        expect(r("air-001", "machine_demand_cfm")).toBe(0);
        expect(scrapped.size).toBeGreaterThan(0);
        expect(scrapped.size + packed.size).toBe(500);
        expect(packed.size).toBeGreaterThan(packsBeforeSetup);
        checkDrainedLot(s, t);
      }
    }
    if (r(cnc, "serial_seq") > 501) speeds.add(r(cnc, "spindle_speed_setpoint"));
  }
  expect(setup).toBe(1200);
  expect(speeds).toEqual(new Set([7500, 9500]));
  expect(r(packer, "last_serial_seq")).toBeGreaterThan(500);
  expect(r(marker, "reject_total")).toBeGreaterThan(0);
  expect(s.errors).toEqual([]);
}, 30000);
