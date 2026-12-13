import { expect, test } from "bun:test";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import { AssetModelSchema } from "../../../packages/shared/src/index.ts";

async function boot(
  model: string,
  inputs: Record<string, number>,
  params: Record<string, number> = {},
) {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(42), lifecycle, faults);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  runtime.registerModel(
    await loadAssetModel(`${import.meta.dir}/../../../packages/content/models/${model}.asset.yaml`),
  );
  if (Object.keys(inputs).length > 0) {
    runtime.registerModel(
      AssetModelSchema.parse({
        schema_version: "2",
        model: { name: "source" },
        members: Object.fromEntries(
          Object.entries(inputs).map(([key, value]) => [
            key,
            { kind: "variable", data_type: "Double", access: "readwrite", default: value },
          ]),
        ),
      }),
    );
    runtime.spawn("source", 1, { assetName: "source-001" });
  }
  const inputBindings = Object.fromEntries(
    Object.keys(inputs).map((member) => [member, { asset: "source-001", member }]),
  );
  runtime.spawn(model, 1, { assetName: "unit-001", inputBindings, parameterOverrides: params });
  return {
    addStandby() {
      runtime.spawn(model, 1, {
        assetName: "standby-001",
        inputBindings: {
          ...inputBindings,
          duty_compressor_stage: { asset: "unit-001", member: "cooling_permit" },
        },
        parameterOverrides: { ...params, standby_unit: 1 },
      });
    },
    run(seconds: number) {
      for (let i = 0; i < seconds; i++) scheduler.tick();
    },
    set(port: string, value: number) {
      runtime.setMemberValue("source-001", port, value);
    },
    command(run: boolean) {
      expect(invokeMethod("unit-001", run ? "Start" : "Stop", {}, runtime).success).toBe(true);
    },
    occupy(occupied: boolean) {
      expect(invokeMethod("unit-001", "SetOccupiedMode", { occupied }, runtime).success).toBe(true);
    },
    occupiedCommand() {
      return graph.getNode("unit-001")?.members.get("occupied_command")?.value;
    },
    read(name: string, asset = "unit-001") {
      const value = graph.getNode(asset)?.previousProcessValues.get(name);
      if (typeof value !== "number") throw new Error(`Missing numeric ${asset}.${name}`);
      return value;
    },
    wear(stage: string) {
      const node = graph.getNode("unit-001");
      const definition = runtime.getModel(model);
      if (!node || !definition) throw new Error(`Missing ${model}`);
      lifecycle.restoreAsset(node, definition, 8500, stage);
    },
    fault(name: string) {
      const node = graph.getNode("unit-001");
      const fault = runtime.getModel(model)?.faults?.find((f) => f.name === name);
      if (!node || !fault) throw new Error(`Unknown fault ${name}`);
      faults.triggerFault(node, fault, bus);
    },
  };
}

test("chiller limits duty by nameplate and measured flow, and requests circulation through a pump outage", async () => {
  const m = await boot("industrial-chiller", { load_demand_kw: 50, flow_m3h: 6 });
  m.run(300);
  expect(m.read("cooling_load_kw")).toBeCloseTo(35);
  expect(m.read("cooling_service_pu")).toBeCloseTo(0.7);
  m.set("flow_m3h", 72);
  m.run(300);
  expect(m.read("coolant_flow_rate")).toBeCloseTo(1200);
  expect(m.read("load_delta_t")).toBeCloseTo(35 / (1.163 * 72), 3);
  m.set("flow_m3h", 3);
  m.run(300);
  expect(m.read("coolant_flow_rate")).toBeCloseTo(50);
  expect(m.read("cooling_load_kw")).toBeCloseTo(19.19, 1);
  expect(m.read("delta_t")).toBeCloseTo(5.5, 1);
  m.set("flow_m3h", 0);
  m.run(5);
  expect(m.read("compressor_stage")).toBe(0);
  expect(m.read("cooling_load_kw")).toBe(0);
  expect(m.read("flow_demand_lpm")).toBeGreaterThan(90);
  m.set("flow_m3h", 6);
  m.run(5);
  expect(m.read("cooling_load_kw")).toBeCloseTo(35);
  m.fault("compressor_failure");
  m.run(5);
  expect(m.read("cooling_service_pu")).toBe(0);
});

test("metered chillers transfer a shared duty without double delivery or standby cycling", async () => {
  const m = await boot("industrial-chiller", {
    load_demand_kw: 20,
    flow_m3h: 6,
    power_available: 1,
  });
  m.addStandby();
  m.run(10);
  expect(m.read("cooling_load_kw")).toBeCloseTo(20);
  m.command(false);
  m.run(5);
  expect(m.read("cooling_load_kw", "standby-001")).toBeCloseTo(20);
  m.command(true);
  for (let i = 0; i < 8; i++) {
    m.run(1);
    expect(
      m.read("cooling_load_kw") + m.read("cooling_load_kw", "standby-001"),
    ).toBeLessThanOrEqual(20);
  }
  expect(m.read("cooling_load_kw")).toBeCloseTo(20);
  m.set("load_demand_kw", 1);
  m.run(30);
  expect(m.read("compressor_stage", "standby-001")).toBe(0);
  m.set("power_available", 0);
  m.run(2);
  expect(m.read("power_draw")).toBe(0);
  expect(m.read("power_draw", "standby-001")).toBe(0);
  m.run(450);
  expect(m.read("supply_temp")).toBeCloseTo(25, 0);
  expect(m.read("return_temp")).toBeCloseTo(25, 0);
  m.set("load_demand_kw", 20);
  m.set("power_available", 1);
  m.run(450);
  expect(m.read("cooling_load_kw")).toBeCloseTo(20);
  expect(m.read("supply_temp")).toBeLessThan(8);
  expect(m.read("supply_temp", "standby-001")).toBeCloseTo(25, 0);
});

test("unbound DX Start restores occupied ventilation after manual vacancy and Stop", async () => {
  const m = await boot("hvac-rtu", {}, { zone_setpoint_cool_c: 30 });
  m.occupy(false);
  m.run(10);
  expect(m.read("supply_fan_speed")).toBeLessThan(6);
  m.command(false);
  m.run(1);
  expect(m.occupiedCommand()).toBe(false);
  m.command(true);
  m.run(10);
  expect(m.occupiedCommand()).toBe(true);
  expect(m.read("supply_fan_speed")).toBeGreaterThan(24);
  m.command(false);
  m.run(1);
  expect(m.occupiedCommand()).toBe(false);
});

test("hydronic RTU applies only served heat, charges only the fan, and retains occupied gains through shutdown", async () => {
  const m = await boot(
    "hvac-rtu",
    { occupancy_pu: 1, outdoor_temp_c: 32, cooling_service_pu: 0, heating_service_pu: 0 },
    { hydronic_mode: 1 },
  );
  m.run(600);
  expect(m.read("cooling_request_kw")).toBeGreaterThan(30);
  expect(m.read("cooling_delivered_kw")).toBe(0);
  expect(m.read("heating_request_kw")).toBe(0);
  expect(m.read("compressor_stage1_tag")).toBe(0);
  expect(m.read("power_draw")).toBeLessThanOrEqual(6);
  const hot = m.read("zone_temperature");
  m.set("cooling_service_pu", 0.5);
  m.run(5);
  expect(m.read("cooling_delivered_kw")).toBeCloseTo(17.5);
  m.set("cooling_service_pu", 1);
  m.run(600);
  expect(m.read("zone_temperature")).toBeLessThan(hot - 4);
  expect(m.read("makeup_air_m3h")).toBeCloseTo(m.read("supply_airflow_cfm") * 0.3398, 1);
  const makeup = m.read("makeup_air_m3h");
  m.fault("dirty_filter");
  m.run(3);
  expect(m.read("makeup_air_m3h")).toBeLessThan(makeup);
  m.command(false);
  m.run(5);
  expect(m.read("makeup_air_m3h")).toBe(0);
  expect(m.read("power_draw")).toBe(0);
  expect(m.read("internal_heat_gain")).toBe(14);
  expect(m.read("cooling_request_kw")).toBe(0);
  m.occupy(false);
  m.command(true);
  m.run(5);
  expect(m.read("internal_heat_gain")).toBe(2);
  m.occupy(true);
  m.run(5);
  expect(m.read("internal_heat_gain")).toBe(14);
  m.set("occupancy_pu", 0);
  m.set("outdoor_temp_c", 0);
  m.run(600);
  expect(m.read("internal_heat_gain")).toBe(2);
  expect(m.read("heating_request_kw")).toBeGreaterThan(0);
  expect(m.read("cooling_request_kw")).toBe(0);
  const cold = m.read("zone_temperature");
  m.set("heating_service_pu", 1);
  m.run(600);
  expect(m.read("zone_temperature")).toBeGreaterThan(cold + 3);
});

for (const [stage, fullOutput] of [
  ["advanced_wear", 475],
  ["critical", 450],
] as const) {
  test(`metered boiler at ${stage} conserves low-load heat and loses peak capacity`, async () => {
    const m = await boot(
      "hot-water-boiler",
      { load_a_kw: 10, flow_m3h: 10, loop_return_temp: 60 },
      { metered_heat: 1 },
    );
    m.wear(stage);
    m.run(900);
    expect(m.read("heat_delivered_kw")).toBeCloseTo(10);
    expect(11.63 * (m.read("supply_temperature") - m.read("return_temperature"))).toBeCloseTo(
      10,
      1,
    );
    m.set("load_a_kw", 500);
    m.set("flow_m3h", 30);
    m.run(30);
    expect(m.read("heat_delivered_kw")).toBeCloseTo(fullOutput);
    expect(m.read("heating_service_pu")).toBeCloseTo(fullOutput / 500);
    m.set("flow_m3h", 0.03);
    m.set("load_a_kw", 0.1);
    m.run(900);
    expect(m.read("supply_temperature")).toBeCloseTo(62.87, 1);
    m.set("flow_m3h", 0);
    m.run(900);
    expect(m.read("supply_temperature")).toBeCloseTo(22, 1);
  });
}

test("buffered boiler lights at 200 kW residual and holds low fire down to 20 kW inclusive", async () => {
  const m = await boot(
    "hot-water-boiler",
    { load_a_kw: 600, upstream_heat_kw: 401, flow_m3h: 10, loop_return_temp: 60 },
    { metered_heat: 1, demand_follow: 1, min_firing_pct: 40 },
  );
  m.run(30);
  expect(m.read("heat_delivered_kw")).toBe(0);
  expect(m.read("fuel_flow")).toBe(0);
  m.set("upstream_heat_kw", 400);
  m.run(30);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(200);
  m.set("upstream_heat_kw", 580);
  m.run(600);
  expect(m.read("firing_rate")).toBe(40);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(200);
  expect(m.read("fuel_flow")).toBeCloseTo(21.739);
  expect(m.read("supply_temperature")).toBeCloseTo(77.2, 1);
  m.set("upstream_heat_kw", 581);
  m.run(2);
  expect(m.read("heat_delivered_kw")).toBe(0);
  expect(m.read("fuel_flow")).toBe(0);
  m.set("upstream_heat_kw", 590);
  m.run(600);
  expect(m.read("heat_delivered_kw")).toBe(0);
  expect(m.read("fuel_flow")).toBe(0);
  expect(m.read("supply_temperature")).toBeCloseTo(60, 1);
});

test("metered boiler without a firing floor trims residual load to 10 kW", async () => {
  const m = await boot(
    "hot-water-boiler",
    { load_a_kw: 600, upstream_heat_kw: 0, flow_m3h: 10, loop_return_temp: 60 },
    { metered_heat: 1, demand_follow: 1 },
  );
  m.run(600);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(232.6);
  m.set("upstream_heat_kw", 590);
  m.run(600);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(10);
  expect(m.read("fuel_flow")).toBeCloseTo(1.087);
  expect(m.read("supply_temperature")).toBeCloseTo(60.86, 1);
});

test("buffered boiler interlocks heat and gas when flow cannot support minimum firing", async () => {
  const m = await boot(
    "hot-water-boiler",
    { load_a_kw: 600, flow_m3h: 10, loop_return_temp: 60 },
    { metered_heat: 1, demand_follow: 1, min_firing_pct: 40 },
  );
  m.run(600);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(232.6);
  expect(m.read("supply_temperature")).toBeCloseTo(80, 1);
  expect(m.read("fuel_flow")).toBeCloseTo(25.28, 1);
  m.set("flow_m3h", 8);
  m.run(2);
  expect(m.read("fuel_flow")).toBe(0);
  expect(m.read("heat_delivered_kw")).toBe(0);
  m.set("flow_m3h", 10);
  m.run(30);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(232.6);
  m.set("flow_m3h", 0);
  m.run(2);
  expect(m.read("fuel_flow")).toBe(0);
  expect(m.read("heat_delivered_kw")).toBe(0);
  m.set("flow_m3h", 30);
  m.run(30);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(500);
  m.fault("circulation_pump_failure");
  m.run(2);
  expect(m.read("fuel_flow")).toBe(0);
  expect(m.read("heat_delivered_kw")).toBe(0);
  m.run(210);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(500);
  const fuelBeforeScale = m.read("fuel_flow");
  m.fault("scale_buildup");
  m.run(10);
  expect(m.read("heat_delivered_kw")).toBeCloseTo(465);
  expect(m.read("fuel_flow")).toBeGreaterThan(fuelBeforeScale);
  m.command(false);
  m.run(1);
  expect(m.read("heating_service_pu")).toBe(0);
  expect(m.read("fuel_flow")).toBe(0);
});
