import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../../packages/cli/src/commands/start/template-loader.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { ContentCatalog, createEngine } from "../../../packages/core/src/index.ts";
import { allocateRegisterBlocks } from "../../../packages/protocols/modbus/src/register-allocator.ts";
import { bootTemplate, type TemplateStack } from "../template-stack.ts";

const path = resolve(
  import.meta.dir,
  "../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
);
const gen = "genset-001";
const pack = "robot-pack";
const stations = ["cnc-op10", "cnc-op20", "robot-transfer", "press-op40", "conveyor-inspect", pack];

async function boot() {
  const s = await bootTemplate(path, { seed: 20261015, timeMultiplier: 1 });
  advance(s, 250);
  return s;
}

function advance(s: Pick<TemplateStack, "scheduler">, seconds: number) {
  for (let i = 0; i < seconds; i++) s.scheduler.tick();
}

function production(s: TemplateStack) {
  return stations.map((id) => [
    s.read(id, "good_count"),
    s.read(id, "scrap_count"),
    s.read(id, "cycle_progress"),
  ]);
}

function submeters(s: TemplateStack) {
  const machines = ["cnc-op10", "cnc-op20", "robot-transfer", "press-op40", pack, "chiller-001"];
  const motors =
    s.read("compressor-001", "motor_current") + s.read("conveyor-inspect", "motor_current");
  return (
    machines.reduce((kw, id) => kw + s.read(id, "power_draw"), 0) +
    (Math.sqrt(3) * 400 * 0.85 * motors) / 1000 +
    s.read("vfd-001", "output_power") / 0.97 +
    5
  );
}

test("Detroit imports match electrical submeters including drive losses without counting the pump twice", async () => {
  const s = await boot();
  const start = s.read(pack, "good_count");
  let activeKwh = 0;
  for (const mode of ["running", "running", "running", "idle"]) {
    const packed = s.read(pack, "good_count");
    if (mode === "idle") {
      for (const id of stations)
        expect(s.runtime.setMemberValue(id, "run_command", false)).toBe(true);
    }
    let expectedKwh = 0;
    let importedKwh = 0;
    for (let t = 0; t < 300; t++) {
      expectedKwh += submeters(s) / 3600;
      s.scheduler.tick();
      importedKwh += s.read(gen, "grid_kw") / 3600;
    }
    expect(Math.abs(importedKwh / expectedKwh - 1)).toBeLessThan(0.01);
    if (mode === "running") activeKwh += importedKwh;
    else {
      expect(s.read(pack, "good_count")).toBe(packed);
      expect(importedKwh).toBeGreaterThan((5 * 300) / 3600);
      expect(importedKwh).toBeLessThan(activeKwh / 3);
    }
  }
  expect(s.read(gen, "fuel_consumed_total")).toBe(0);
  expect(s.read(pack, "good_count")).toBeGreaterThan(start);
  expect(s.errors).toEqual([]);
});

async function peak(mode: "healthy" | "concurrent" | "staggered") {
  const s = await boot();
  advance(s, 15);
  const start = s.read(pack, "good_count");
  if (mode !== "healthy")
    expect(s.runtime.setMemberValue("vfd-001", "frequency_setpoint", 55)).toBe(true);
  let grid = 0,
    air = 0,
    drive = 0;
  for (let t = 0; t < 22; t++) {
    if (mode !== "healthy" && t === (mode === "concurrent" ? 0 : 15))
      expect(s.runtime.setParameter("compressor-001", "load_pressure", 8.2).success).toBe(true);
    s.scheduler.tick();
    grid = Math.max(grid, s.read(gen, "grid_kw"));
    air += s.read("compressor-001", "motor_current");
    drive += s.read("vfd-001", "output_power");
  }
  expect(s.errors).toEqual([]);
  return { grid, air, drive, packed: s.read(pack, "good_count") - start };
}

test("concurrent air recharge and coolant speed increase raise the short-window peak at equal output", async () => {
  const healthy = await peak("healthy");
  const concurrent = await peak("concurrent");
  const staggered = await peak("staggered");
  expect(healthy.packed).toBeGreaterThan(0);
  expect(concurrent.packed).toBe(healthy.packed);
  expect(staggered.packed).toBe(healthy.packed);
  expect(concurrent.air).toBeGreaterThan(healthy.air);
  expect(concurrent.drive).toBeGreaterThan(healthy.drive);
  expect(concurrent.grid).toBeGreaterThan(healthy.grid + 10);
  expect(staggered.grid).toBeLessThan(concurrent.grid);
});

test("scoped Detroit outage stops the flow without shifting the legacy backup plant's registers", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "detroit-power-"));
  try {
    const catalog = new ContentCatalog({ cwd: dir, miravoHome: dir });
    const s = createEngine({
      factoryName: "detroit",
      seed: 20261015,
      persistence: { enabled: false },
    });
    s.setTemplateLoader(createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)));
    const load = (templatePath: string) => s.execute({ type: "loadTemplate", templatePath });
    expect((await load(path)).success).toBe(true);
    const read = (asset: string, member: string) =>
      s.runtime.getAsset(asset)?.members.get(member)?.value;
    const id = `acme-detroit-${gen}`;
    const source = "acme-detroit-cnc-op10";
    advance(s, 20);
    expect(s.runtime.getAssets().size).toBe(11);
    const progress = read(source, "cycle_progress");
    expect(progress).toBeGreaterThan(0);
    expect(s.runtime.setMemberValue(id, "available", false)).toBe(true);
    expect(s.runtime.setMemberValue(id, "grid_available", false)).toBe(true);
    advance(s, 90);
    expect(read(source, "cycle_progress")).toBe(progress);
    expect(read(source, "good_count")).toBe(0);
    expect(read(id, "fuel_consumed_total")).toBe(0);
    expect(read(id, "unserved_kw")).toBeGreaterThan(5);

    expect((await load("backup-power")).success).toBe(true);
    const legacy = [...s.runtime.getAssets().values()].filter(
      (a) => a.assetType === "diesel-generator",
    );
    const { state } = allocateRegisterBlocks(
      legacy.map((a) => ({ assetId: a.id, members: a.memberDefs })),
    );
    expect(state.blocks.get("backup-power-generator-002")?.base).toBe(64);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.each([50, 60])(
  "rated load stays qualified at %i Hz until a degraded governor trips",
  async (hz) => {
    const model = await loadAssetModel(resolve(path, "../standby-generator.asset.yaml"));
    const { runtime, scheduler } = createEngine({
      factoryName: "rated",
      seed: 42,
      tickIntervalMs: 1000,
      persistence: { enabled: false },
    });
    if (!model.inputs?.chiller_kw) throw new Error("Restore the chiller feeder.");
    model.inputs.chiller_kw.default = 395;
    for (const fault of model.faults ?? []) {
      if (fault.name === "governor_fault") fault.trigger.rate_per_hour = 360000;
    }
    runtime.registerModel(model);
    runtime.spawn("standby-generator", 1, {
      assetName: gen,
      variation: 0,
      parameterOverrides: { rated_frequency_hz: hz, essential_kw: 5 },
    });
    expect(runtime.setMemberValue(gen, "grid_available", false)).toBe(true);
    advance({ scheduler }, 25);
    const node = runtime.getAsset(gen);
    for (let i = 0; i < 30; i++) {
      scheduler.tick();
      expect(node?.members.get("load_actual")?.value).toBe(400);
      expect(node?.members.get("utility_permit")?.value).toBe(1);
    }
    expect(runtime.maintainAsset(gen, { reason: "manual", stage: "degraded" })).toBe(true);
    scheduler.tick();
    expect(node?.activeFaults.has("governor_fault")).toBe(true);
  },
);

test("a 60 kVA set keeps the utility feeder closed through a multi-step compressor pickup", async () => {
  const s = await boot();
  const meter = (key: string) => s.read(gen, key);
  expect(s.runtime.setParameter(gen, "rated_power_kva", 60).success).toBe(true);
  expect(s.runtime.setMemberValue(gen, "grid_available", false)).toBe(true);
  advance(s, 12);
  expect(meter("utility_permit")).toBe(1);
  let ramping = false;
  for (let t = 0; t < 15; t++) {
    const previous = meter("load_actual");
    s.scheduler.tick();
    expect(s.read("compressor-001", "motor_current")).toBeGreaterThan(20);
    expect(meter("utility_permit")).toBe(1);
    expect(meter("load_actual") - previous).toBeLessThanOrEqual(12);
    if (meter("load_actual") < meter("load_setpoint")) {
      ramping = true;
      expect(meter("unserved_kw")).toBeGreaterThan(meter("production_kw"));
    }
  }
  expect(ramping).toBe(true);
  expect(meter("load_actual")).toBeGreaterThan(17);
  expect(meter("load_actual")).toBeCloseTo(meter("load_setpoint"));
  expect(meter("unserved_kw")).toBeCloseTo(meter("production_kw"));

  expect(s.runtime.setParameter(gen, "rated_power_kva", 55).success).toBe(true);
  for (let t = 0; t < 15; t++) {
    s.scheduler.tick();
    expect(meter("utility_permit")).toBe(0);
  }
  expect(meter("load_actual")).toBe(5);
  expect(s.read("compressor-001", "motor_current")).toBe(0);
  expect(s.errors).toEqual([]);
});

test("a 50 kVA set reserved for 40 kW essential service cannot energize utilities", async () => {
  const s = await boot();
  expect(s.runtime.setParameter(gen, "rated_power_kva", 50).success).toBe(true);
  expect(s.runtime.setParameter(gen, "essential_kw", 40).success).toBe(true);
  expect(s.runtime.triggerFault("compressor-001", "valve_leak")).toBe("triggered");
  expect(s.runtime.setMemberValue(gen, "grid_available", false)).toBe(true);
  for (let t = 0; t < 60; t++) {
    s.scheduler.tick();
    expect(s.read(gen, "utility_permit")).toBe(0);
  }
  expect(s.read(gen, "load_actual")).toBe(40);
  expect(s.read(gen, "unserved_kw")).toBeCloseTo(
    s.read(gen, "production_kw") + s.read(gen, "utility_kw"),
  );
  expect(s.read("vfd-001", "output_frequency")).toBe(0);
  expect(s.read("chiller-001", "cooling_permit")).toBe(0);
  expect(s.read("compressor-001", "motor_current")).toBe(0);
  expect(s.read("vfd-001", "dc_bus_voltage")).toBeLessThan(10);
  expect(s.runtime.setMemberValue(gen, "grid_available", true)).toBe(true);
  advance(s, 17);
  const charging = s.read("vfd-001", "dc_bus_voltage");
  expect(charging).toBeGreaterThan(100);
  expect(charging).toBeLessThan(400);
  advance(s, 15);
  expect(s.read("vfd-001", "dc_bus_voltage")).toBeGreaterThan(500);
  expect(s.read("compressor-001", "motor_current")).toBeGreaterThan(2);
  expect(s.errors).toEqual([]);
});

test("Detroit sheds production, starts on qualified voltage, restores utilities first and cools down unloaded", async () => {
  const s = await boot();
  const meter = (key: string) => s.read(gen, key);
  const before = production(s);
  const packed = s.read(pack, "good_count");
  expect(packed).toBeGreaterThan(0);
  expect(s.runtime.setMemberValue(gen, "grid_available", false)).toBe(true);
  let generated = 0;
  let utilityEnergy = 0;
  for (let t = 1; t <= 60; t++) {
    if (t >= 20) {
      utilityEnergy +=
        5 +
        s.read("chiller-001", "power_draw") +
        s.read("vfd-001", "output_power") / 0.97 +
        Math.sqrt(3) * 0.4 * 0.85 * s.read("compressor-001", "motor_current");
    }
    s.scheduler.tick();
    expect(meter("grid_kw")).toBe(0);
    expect(meter("unserved_kw")).toBeGreaterThan(0);
    expect(production(s)).toEqual(before);
    if (t <= 7) expect(meter("load_actual")).toBe(0);
    if (t === 6) {
      expect(s.read("vfd-001", "output_frequency")).toBe(0);
      expect(s.read("chiller-001", "cooling_permit")).toBe(0);
      expect(s.read("compressor-001", "motor_current")).toBe(0);
    }
    if (t === 9) {
      expect(meter("ready")).toBe(1);
      expect(meter("load_actual")).toBe(5);
      expect(meter("utility_permit")).toBe(0);
    }
    if (t >= 20) {
      generated += meter("load_actual");
      expect(meter("unserved_kw")).toBeCloseTo(meter("production_kw"));
    }
  }
  expect(Math.abs(generated / utilityEnergy - 1)).toBeLessThan(0.01);
  expect(meter("fuel_consumed_total")).toBeGreaterThan(0);
  expect(meter("fuel_level_percent")).toBeLessThan(100);
  expect(s.runtime.setMemberValue(gen, "grid_available", true)).toBe(true);
  advance(s, 15);
  expect(production(s)).toEqual(before);
  expect(meter("grid_kw")).toBe(0);
  advance(s, 1);
  expect(meter("grid_kw")).toBeGreaterThan(0);
  expect(meter("unserved_kw")).toBe(0);
  expect(meter("load_actual")).toBe(0);
  expect(meter("fuel_rate")).toBeGreaterThan(0);
  advance(s, 30);
  expect(meter("fuel_rate")).toBe(0);
  advance(s, 180);
  expect(s.read(pack, "good_count")).toBeGreaterThan(packed);
  expect(s.errors).toEqual([]);
});
