import { expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const ats = "switchgear-001";
const day = "tank-002";
const bulk = "tank-001";
const engines = ["generator-001", "generator-002", "generator-003"];

async function fuelSystem() {
  const { runtime, read, scheduler } = await bootTemplate(builtinTemplatePath("backup-power"), {
    seed: 11,
    timeMultiplier: 1,
  });
  const inventory = () =>
    read(bulk, "inventory_percent") * 200 + read(day, "inventory_percent") * 30;
  const consumed = () => engines.reduce((sum, id) => sum + read(id, "fuel_consumed_total"), 0);
  let leak = 0;
  let burn = 0;
  const run = (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      scheduler.tick();
      leak += read(day, "leak_lps");
      burn += engines.reduce((sum, id) => sum + read(id, "fuel_rate"), 0) / 3600;
    }
  };
  const balance = () => {
    const pendingBurn = engines.reduce((sum, id) => sum + read(id, "fuel_rate"), 0) / 3600;
    const pendingDebit = read(day, "transfer_lps");
    expect(consumed()).toBeCloseTo(burn, 5);
    expect(inventory() - pendingDebit - pendingBurn + leak + burn).toBeCloseTo(11500, 4);
  };
  return { run, balance, inventory, consumed, read, runtime };
}

test("standby holds fuel; engine burn starts a metered refill that stops at the high switch", async () => {
  const { run, balance, inventory, consumed, read, runtime } = await fuelSystem();
  run(1900);
  expect(inventory()).toBe(11500);
  expect(consumed()).toBe(0);
  runtime.setMemberValue(ats, "grid_available", false);
  run(2300);
  expect(consumed()).toBeGreaterThan(150);
  expect(read(day, "transfer_lps")).toBe(1);
  expect(read(bulk, "draw_rate_lps")).toBe(1);
  expect(read("generator-001", "fuel_level_percent")).toBeCloseTo(
    read(day, "inventory_percent"),
    1,
  );
  balance();
  runtime.triggerFault(day, "inlet_valve_stuck");
  run(15);
  expect(read(day, "transfer_lps")).toBeCloseTo(0.2, 5);
  expect(read(bulk, "draw_rate_lps")).toBeCloseTo(0.2, 5);
  balance();
  runtime.clearFault(day, "inlet_valve_stuck");
  runtime.setMemberValue(ats, "grid_available", true);
  run(1500);
  expect(read(day, "inventory_percent")).toBeCloseTo(90, 0);
  expect(read(day, "transfer_lps")).toBe(0);
  expect(read(bulk, "draw_rate_lps")).toBe(0);
  expect(read(day, "draw_rate_lps")).toBe(0);
  balance();
}, 10000);

test("a sustained day tank leak outruns refill, trips all engines, then refill permits a fresh start", async () => {
  const { run, balance, read, runtime } = await fuelSystem();
  run(60);
  runtime.setMemberValue(ats, "grid_available", false);
  run(45);
  expect(read(ats, "unserved_kw")).toBe(0);
  for (let i = 0; i < 3; i++) {
    runtime.triggerFault(day, "outlet_leak");
    run(580);
    runtime.clearFault(day, "outlet_leak");
  }
  expect(read(day, "inventory_percent")).toBeLessThan(1);
  expect(read(ats, "served_kw")).toBe(0);
  for (const id of engines) expect(read(id, "fuel_rate")).toBe(0);
  balance();
  run(90);
  expect(read(day, "inventory_percent")).toBeGreaterThan(2);
  expect(read(ats, "served_kw")).toBe(0);
  run(100);
  expect(read(ats, "generation_kw")).toBeGreaterThan(1000);
  expect(read(ats, "unserved_kw")).toBe(0);
  balance();
}, 10000);
