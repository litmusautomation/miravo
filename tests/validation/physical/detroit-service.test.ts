import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { bootTemplate } from "../template-stack.ts";

const path = resolve(
  import.meta.dir,
  "../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
);

test("Detroit repairs a phase loss in 20 simulated minutes and the coolant loop restarts", async () => {
  const s = await bootTemplate(path, { seed: 20261016, timeMultiplier: 1 });
  const tick = (seconds: number) => {
    for (let i = 0; i < seconds; i++) s.scheduler.tick();
  };
  const drive = "vfd-001";
  const flow = () => s.read("pump-coolant", "flow_rate");
  tick(90);
  expect(flow()).toBeGreaterThan(1);
  s.runtime.triggerFault(drive, "input_phase_loss");
  tick(1200);
  expect(flow()).toBeLessThan(0.1);
  expect(s.read(drive, "output_speed_rpm")).toBe(0);
  expect(s.runtime.getAsset(drive)?.activeFaults.has("input_phase_loss")).toBe(true);
  tick(1);
  expect(s.runtime.getAsset(drive)?.activeFaults.has("input_phase_loss")).toBe(false);
  tick(90);
  expect(flow()).toBeGreaterThan(1);
  const packed = s.read("robot-pack", "good_count");
  tick(360);
  expect(s.read("robot-pack", "good_count")).toBeGreaterThan(packed);
  expect(s.errors).toEqual([]);
});

test("OP10 spindle replacement preserves two hours of lost production and resumes the line", async () => {
  const s = await bootTemplate(path, { seed: 20261017, timeMultiplier: 300 });
  const id = "cnc-op10";
  const completed = () => s.read(id, "good_count");
  s.scheduler.tick();
  const before = completed();
  expect(before).toBeGreaterThan(0);
  expect(s.runtime.maintainAsset(id, { reason: "manual", stage: "critical" })).toBe(true);
  const running = s.read(id, "time_running_s");
  const scheduled = s.read(id, "scheduled_time_s");
  s.runtime.triggerFault(id, "spindle_seizure");
  s.scheduler.tick();
  const hours = s.runtime.getAsset(id)?.operatingHours;
  for (let i = 0; i < 23; i++) s.scheduler.tick();
  expect(s.runtime.getAsset(id)?.activeFaults.has("spindle_seizure")).toBe(true);
  expect(s.runtime.getAsset(id)?.operatingHours).toBe(hours);
  expect(s.read(id, "time_running_s")).toBe(running);
  expect(s.read(id, "scheduled_time_s") - scheduled).toBeGreaterThan(6000);
  expect(completed()).toBe(before);
  s.scheduler.setTimeMultiplier(1);
  s.scheduler.tick();
  expect(s.runtime.getAsset(id)?.lifecycleStage).toBe("degraded");
  expect(s.runtime.getAsset(id)?.activeFaults.has("spindle_seizure")).toBe(false);
  s.scheduler.setTimeMultiplier(300);
  s.scheduler.tick();
  expect(completed()).toBeGreaterThan(before);
  expect(s.errors).toEqual([]);
});
