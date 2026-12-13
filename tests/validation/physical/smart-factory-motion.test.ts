import { expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const wash = "wash-001";
const boot = () => bootTemplate(builtinTemplatePath("smart-factory"), { timeMultiplier: 1 });

test("the wash belt moves each piece past both sensors even during the standalone hourly stop", async () => {
  const s = await boot();
  const read = (key: string) => s.read(wash, key);
  const signal = (key: string) => s.graph.getNode(wash)?.members.get(key)?.value === true;
  let entries = 0;
  let exits = 0;
  let entry = false;
  let exit = false;
  let completed = 0;
  for (let t = 0; t < 3600; t++) {
    s.scheduler.tick();
    if (signal("product_present_entry") && !entry) entries++;
    if (signal("product_present_exit") && !exit) exits++;
    entry = signal("product_present_entry");
    exit = signal("product_present_exit");
    expect(exits).toBe(completed);
    expect(entries - exits).toBeWithin(0, 2);
    if (read("cycle_progress") > 0.1 && read("cycle_progress") < 0.95) {
      expect(signal("running")).toBe(true);
      expect(read("speed_feedback")).toBeCloseTo(1.5, 2);
    }
    completed = read("good_count");
  }
  expect(exits).toBeGreaterThan(70);
  expect(s.errors).toEqual([]);
});

test("machine hour meters count operating seconds across spindle speeds, ramps and press phases", async () => {
  const s = await boot();
  for (const id of ["cnc-001", wash, "press-001"]) {
    const gate = id === "press-001" ? "run_command" : "running";
    const node = s.graph.getNode(id);
    expect(node?.memberDefs.get("runtime_hours")?.unit).toBe("h");
    const start = s.read(id, "runtime_hours");
    let seconds = 0;
    for (let t = 0; t < 600; t++) {
      s.scheduler.tick();
      if (node?.members.get(gate)?.value === true) seconds++;
    }
    expect(seconds).toBeGreaterThan(200);
    expect(Math.abs((s.read(id, "runtime_hours") - start) * 3600 - seconds)).toBeLessThan(1.01);
  }
  expect(s.errors).toEqual([]);
});

test("wash recipe rejects speed overrides, including methods that write speed", async () => {
  const s = await boot();
  for (const [method, args] of [
    ["SetSpeed", { speed_mps: 0.1 }],
    ["Stop", {}],
    ["Start", {}],
  ] as const) {
    expect(invokeMethod(wash, method, args, s.runtime)).toMatchObject({
      success: false,
      outputs: { accepted: false },
    });
  }
  expect(s.runtime.writeMember(wash, "speed_setpoint", 0.1)).toMatchObject({
    success: false,
    reason: "not-writable",
  });
  s.scheduler.tick();
  expect(s.read(wash, "speed_setpoint")).toBe(1.5);
});

test("a manual stop holds the same wash serial until drive restart", async () => {
  const s = await boot();
  const read = (key: string) => s.read(wash, key);
  for (let t = 0; t < 180 && read("cycle_progress") < 0.25; t++) s.scheduler.tick();
  const serial = read("serial_seq");
  expect(serial).toBeGreaterThan(0);
  expect(s.runtime.setMemberValue(wash, "run_command", false)).toBe(true);
  for (let t = 0; t < 5; t++) s.scheduler.tick();
  const stopped = read("cycle_progress");
  for (let t = 0; t < 120; t++) {
    s.scheduler.tick();
    expect(read("speed_feedback")).toBe(0);
    expect(read("cycle_progress")).toBe(stopped);
    expect(read("serial_seq")).toBe(serial);
    expect(read("product_presence_exit_tag")).toBe(0);
  }
  expect(s.runtime.setMemberValue(wash, "run_command", true)).toBe(true);
  for (let t = 0; t < 35; t++) s.scheduler.tick();
  expect(read("last_serial_seq")).toBe(serial);
  expect(s.errors).toEqual([]);
});

test("a slipping wash belt carries the first serial 45 m before transfer", async () => {
  const s = await boot();
  const read = (key: string) => s.read(wash, key);
  for (let t = 0; t < 180 && !read("serial_seq"); t++) s.scheduler.tick();
  const serial = read("serial_seq");
  expect(serial).toBeGreaterThan(0);
  s.runtime.triggerFault(wash, "belt_slip");
  let distance = 0;
  for (let t = 0; t < 60 && !read("good_count"); t++) {
    s.scheduler.tick();
    expect(read("speed_feedback")).toBeLessThan(1.3);
    distance += read("speed_feedback");
    expect(read("product_presence_exit_tag")).toBe(0);
  }
  expect(distance).toBeGreaterThanOrEqual(45);
  expect(read("last_serial_seq")).toBe(serial);
  s.scheduler.tick();
  expect(read("product_presence_exit_tag")).toBe(1);
  expect(s.errors).toEqual([]);
});
