import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadTemplate } from "../../../packages/core/src/config-loader.ts";
import { bootTemplate, type TemplateStack } from "../template-stack.ts";

const path = resolve(
  import.meta.dir,
  "../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
);
const source = "cnc-op10";
const pack = "robot-pack";
const stations = [source, "cnc-op20", "robot-transfer", "press-op40", "conveyor-inspect", pack];

async function boot() {
  const { settings } = await loadTemplate(path);
  if (settings?.seed === undefined) throw new Error("Set settings.seed in the Detroit template.");
  return bootTemplate(path, { seed: settings.seed, timeMultiplier: settings.time_multiplier });
}

function text(s: TemplateStack, id: string, key: string) {
  return String(s.graph.getNode(id)?.members.get(key)?.value);
}

function advance(s: TemplateStack, ticks: number) {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

test("Detroit starts empty and packs its first blank only after all six operations", async () => {
  const s = await boot();
  advance(s, 1);
  expect(s.read(source, "serial_seq")).toBe(1);
  for (const id of stations.slice(1)) expect(s.read(id, "serial_seq")).toBe(0);
  const blank = text(s, source, "serial_id");
  for (let t = 1; t < 300 && !s.read(pack, "good_count"); t++) s.scheduler.tick();
  expect(s.read(pack, "good_count")).toBe(1);
  expect(text(s, pack, "last_serial_id")).toBe(blank);
  expect(text(s, pack, "last_serial_product_code")).toBe("DET-A");
  expect(text(s, pack, "last_serial_lot_id")).toBe("DETA-000001");
  const history: {
    station: string;
    started: number;
    finished: number;
    handedOff: number;
    disposition: string;
  }[] = JSON.parse(text(s, pack, "last_serial_history"));
  expect(history.map((step) => step.station)).toEqual(stations);
  let available = 0;
  for (const step of history) {
    expect(step.disposition).toBe("good");
    expect(step.started).toBeGreaterThanOrEqual(available);
    expect(step.finished).toBeGreaterThan(step.started);
    expect(step.handedOff).toBeGreaterThanOrEqual(step.finished);
    available = step.handedOff;
  }
  expect(available).toBeGreaterThanOrEqual(175);
  expect(s.errors).toEqual([]);
});

test("Detroit drains 400 attempts during setup, excludes rejects and cuts DET-B at reduced speed", async () => {
  const s = await boot();
  const packed = new Set<number>();
  const rejects = new Set<number>();
  let setup = 0;
  let beforeSetup = 0;
  let drained = false;
  let reducedSpeed = false;
  for (let t = 0; t < 27000; t++) {
    const held = stations.map((id) => s.read(id, "serial_seq"));
    const scrap = stations.map((id) => s.read(id, "scrap_count"));
    s.scheduler.tick();
    for (const [index, id] of stations.entries()) {
      if (s.read(id, "scrap_count") !== scrap[index]) rejects.add(held[index] ?? 0);
    }
    if (s.read(pack, "good_count") > packed.size) {
      const seq = s.read(pack, "last_serial_seq");
      if (seq > 400) break;
      packed.add(seq);
    }
    if (text(s, source, "stop_reason") === "changeover") {
      if (!setup) beforeSetup = packed.size;
      setup++;
      expect(s.read(source, "good_count") + s.read(source, "scrap_count")).toBe(400);
      expect(text(s, source, "state_label")).toBe("down_planned");
      if (packed.size > beforeSetup && packed.size + rejects.size === 400) drained = true;
    }
    if (s.read(source, "serial_seq") > 400 && s.read(source, "spindle_speed_setpoint") === 7500)
      reducedSpeed = true;
  }
  expect(setup).toBe(900);
  expect(drained).toBe(true);
  expect(rejects.size).toBeGreaterThan(0);
  for (let seq = 1; seq <= 400; seq++) expect(packed.has(seq)).not.toBe(rejects.has(seq));
  expect(reducedSpeed).toBe(true);
  expect(text(s, pack, "last_serial_product_code")).toBe("DET-B");
  expect(text(s, pack, "last_serial_lot_id")).toBe("DETB-000002");
  expect(s.errors).toEqual([]);
}, 30000);

test("Detroit air loss interrupts a pack without losing the piece; work resumes after recharge", async () => {
  const s = await boot();
  advance(s, 250);
  expect(s.read(pack, "good_count")).toBeGreaterThan(0);
  s.runtime.triggerFault("compressor-001", "valve_leak");
  let low = 0;
  let stopped = 0;
  for (let t = 1; t <= 100; t++) {
    s.scheduler.tick();
    if (!low && s.read("compressor-001", "header_pressure") < 6.5) low = t;
    if (!stopped && text(s, "press-op40", "active_fault_code") === "air_pressure_loss") stopped = t;
  }
  expect(low).toBeGreaterThan(0);
  expect(stopped).toBeGreaterThan(low);
  const interrupted = text(s, pack, "serial_id");
  expect(interrupted).not.toBe("");
  expect(text(s, pack, "active_fault_code")).toBe("gripper_misgrip");
  const count = s.read(pack, "good_count");
  advance(s, 120);
  expect(s.read(pack, "good_count")).toBe(count);
  for (let i = 0; i < 180 && s.read(pack, "good_count") === count; i++) s.scheduler.tick();
  expect(s.read("compressor-001", "header_pressure")).toBeGreaterThan(6.5);
  expect(text(s, pack, "last_serial_id")).toBe(interrupted);
  expect(s.read(pack, "good_count")).toBe(count + 1);
  expect(s.errors).toEqual([]);
});

test("Detroit restores cooling and production after a drive trip during the night shift", async () => {
  const s = await boot();
  s.scheduler.setTimeMultiplier(300);
  advance(s, 22 * 12 - 1);
  s.scheduler.setTimeMultiplier(1);
  const mills = [source, "cnc-op20"];
  const initial = new Map(mills.map((id) => [id, s.read(id, "sump_temp")]));
  expect(s.read("pump-coolant", "flow_rate")).toBeGreaterThan(5);
  expect(s.read("chiller-001", "cooling_load_kw")).toBeGreaterThan(10);
  for (const id of mills) expect(s.read(id, "cooling_delivered_kw")).toBeGreaterThan(0);
  s.runtime.triggerFault("vfd-001", "overcurrent");
  advance(s, 100);
  expect(s.read("pump-coolant", "flow_rate")).toBe(0);
  expect(s.read("chiller-001", "cooling_load_kw")).toBe(0);
  for (const [id, temp] of initial) {
    expect(s.read(id, "cooling_delivered_kw")).toBe(0);
    expect(s.read(id, "sump_temp") - temp).toBeGreaterThan(1);
  }
  advance(s, 800);
  expect(text(s, source, "stop_reason")).toBe("coolant_overtemp");
  expect(s.read(source, "sump_temp")).toBeGreaterThan(34);
  const packed = s.read(pack, "good_count");
  expect(s.runtime.clearFault("vfd-001", "overcurrent")).toBe(true);
  advance(s, 30);
  expect(s.read("pump-coolant", "flow_rate")).toBeGreaterThan(5);
  expect(s.read(source, "coolant_run_inhibit")).toBe(1);
  advance(s, 900);
  for (const id of mills) {
    expect(s.read(id, "sump_temp")).toBeLessThan(26);
    expect(s.read(id, "coolant_run_inhibit")).toBe(0);
  }
  expect(s.read(pack, "good_count")).toBeGreaterThan(packed + 5);
  expect(s.errors).toEqual([]);
}, 30000);
