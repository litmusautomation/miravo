import { describe, expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const B = "zone-b-001";
const C = "zone-c-001";
const D = "zone-d-001";
const G = "gowning-001";

async function boot() {
  const stack = await bootTemplate(builtinTemplatePath("pharma-cleanroom"), {
    seed: 11,
    timeMultiplier: 1,
  });
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t++) stack.scheduler.tick();
    expect(stack.errors).toEqual([]);
  };
  const command = (id: string, method: string, args = {}) => {
    expect(invokeMethod(id, method, args, stack.runtime).success).toBe(true);
  };
  const checkLoad = (plant: string, load: string, branch: string) => {
    const total = [B, C, D, G].reduce((sum, id) => sum + stack.read(id, branch), 0);
    run(1);
    expect(stack.read(plant, load)).toBeCloseTo(total, 2);
  };
  run(60);
  return { ...stack, run, command, checkLoad };
}

describe("Pharma cleanroom: B → C → D → gowning → corridor", () => {
  test("normal supply, recirculation and signed boundaries reconcile in every grade", async () => {
    const { read, graph, run } = await boot();
    let closed = 0;
    for (let t = 0; t < 600 && closed < 45; t++) {
      run(1);
      closed = [B, C, D, G].every((id) => read(id, "door_event_tag") === 0) ? closed + 1 : 0;
    }
    expect(closed).toBe(45);
    for (const [tag, unit] of [
      ["boundary_dp_pa", "Pa"],
      ["makeup_flow_m3h", "m3/h"],
      ["air_changes_per_hour", "ACH"],
      ["particle_count_5um", "count/m3"],
      ["cooling_request_kw", "kW"],
      ["cooling_delivered_kw", "kW"],
      ["coil_service_pu", "pu"],
      ["humidification_request_kw", "kW"],
      ["relative_humidity", "%"],
    ] as const) {
      expect(graph.getNode(B)?.memberDefs.get(tag)?.unit).toBe(unit);
    }
    for (const [id, volume, design] of [
      [B, 120, 50],
      [C, 300, 25],
      [D, 450, 15],
      [G, 80, 12],
    ] as const) {
      expect(read(id, "boundary_dp_pa")).toBeWithin(6, 14);
      const flow = read(id, "supply_airflow");
      expect(read(id, "air_changes_per_hour")).toBeWithin(design * 0.97, design * 1.03);
      expect(Math.abs(read(id, "air_changes_per_hour") * volume - flow)).toBeLessThan(25);
      expect(
        Math.abs(read(id, "makeup_flow_m3h") + read(id, "recirculation_m3h") - flow),
      ).toBeLessThan(25);
      expect(read(id, "makeup_flow_m3h")).toBeCloseTo(0.15 * volume * design, 1);
    }
  });

  for (const [unit, served, other] of [
    ["makeup-air-001", [B, C], [D, G]],
    ["makeup-air-002", [D, G], [B, C]],
  ] as const) {
    test(`${unit} loss removes only its pair's makeup, not local circulation`, async () => {
      const { read, command, run } = await boot();
      const available = read(unit, "makeup_air_m3h");
      run(1);
      const bypass = served.reduce((sum, id) => sum + read(id, "makeup_bypass_m3h"), 0);
      const allocated = () => served.reduce((sum, id) => sum + read(id, "makeup_flow_m3h"), 0);
      expect(allocated()).toBeLessThanOrEqual(available);
      expect(Math.abs((allocated() + bypass) / available - 1)).toBeLessThan(0.01);
      command(unit, "Stop");
      run(50);
      expect(allocated()).toBe(0);
      for (const id of served) {
        expect(read(id, "differential_pressure")).toBeLessThan(2);
        expect(read(id, "ach_ratio")).toBeWithin(0.95, 1.05);
      }
      for (const id of other) {
        expect(read(id, "makeup_flow_m3h")).toBeGreaterThan(100);
        expect(read(id, "differential_pressure")).toBeGreaterThan(7);
      }
      command(unit, "Start");
      run(140);
      for (const id of served) expect(read(id, "boundary_dp_pa")).toBeGreaterThan(5);
    });
  }

  test("a brief door opening clears without an alarm; a held door admits particles and counts once", async () => {
    const { read, run, runtime } = await boot();
    for (let t = 0; t < 600 && !read(B, "door_event_tag"); t++) run(1);
    expect(read(B, "door_event_tag")).toBe(1);
    run(15);
    expect(Math.abs(read(B, "boundary_dp_pa"))).toBeLessThan(3);
    run(160);
    expect(read(B, "dp_excursion_count")).toBe(0);
    const before = read(B, "particle_count_5um");
    runtime.triggerFault(B, "door_left_open");
    run(90);
    expect(read(B, "dp_alarm_tag")).toBe(0);
    run(70);
    expect(read(B, "dp_alarm_tag")).toBe(1);
    expect(read(B, "particle_count_5um")).toBeGreaterThan(before * 1.4);
    run(450);
    expect(read(B, "dp_alarm_tag")).toBe(0);
    expect(read(B, "dp_excursion_count")).toBe(1);
    expect(read(B, "particle_count_5um")).toBeLessThan(before * 1.4);
  });

  test("AHU energy tracks metered draw and stops accumulating when off", async () => {
    const { read, run, command } = await boot();
    const energy = read(B, "energy_total");
    let consumed = 0;
    for (let i = 0; i < 120; i++) {
      run(1);
      consumed += read(B, "power_draw") / 3600;
    }
    expect(Math.abs((read(B, "energy_total") - energy) / consumed - 1)).toBeLessThan(0.01);
    command(B, "Stop");
    run(30);
    const stopped = read(B, "energy_total");
    run(60);
    expect(read(B, "energy_total")).toBe(stopped);
  });

  test("fan shutdown stops filtration; pressure recovers before either particle channel", async () => {
    const { read, run, command } = await boot();
    command(B, "Stop");
    run(240);
    expect(read(B, "air_changes_per_hour")).toBe(0);
    expect(read(B, "makeup_flow_m3h")).toBe(0);
    expect(read(B, "boundary_dp_pa")).toBeLessThan(-15);
    const counts = () => [read(B, "particle_count_0_5um"), read(B, "particle_count_5um")] as const;
    const [fine, large] = counts();
    expect(fine).toBeGreaterThan(50000);
    expect(large).toBeGreaterThan(400);
    command(B, "Start");
    run(50);
    expect(read(B, "boundary_dp_pa")).toBeGreaterThan(5);
    const [peakFine, peakLarge] = counts();
    expect(peakFine).toBeGreaterThan(fine * 0.5);
    expect(peakLarge).toBeGreaterThan(large * 0.5);
    run(72);
    const [nextFine, nextLarge] = counts();
    expect(nextFine / peakFine).toBeWithin(0.3, 0.5);
    expect(nextLarge / peakLarge).toBeWithin(0.3, 0.55);
    run(400);
    expect(counts()[0]).toBeLessThan(12000);
    expect(counts()[1]).toBeLessThan(200);
    expect(read(B, "dp_alarm_tag")).toBe(0);
  });

  test("HEPA loading reduces effective air changes and breaches the B/C pressure step", async () => {
    const { read, run, runtime, command } = await boot();
    runtime.triggerFault(B, "hepa_filter_loading");
    run(1900);
    expect(read(B, "air_changes_per_hour")).toBeWithin(41, 44);
    expect(read(B, "hepa_filter_dp")).toBeGreaterThan(330);
    expect(read(B, "boundary_dp_pa")).toBeLessThan(0);
    expect(read(B, "dp_alarm_tag")).toBe(1);
    command(B, "ResetFault");
    run(1200);
    expect(read(B, "air_changes_per_hour")).toBeWithin(48, 52);
    expect(read(B, "hepa_filter_dp")).toBeLessThan(280);
    expect(read(B, "dp_alarm_tag")).toBe(0);
  });

  test("a local coil loss unloads the chiller as the room warms, then restores cooling", async () => {
    const { read, run, runtime, command, checkLoad } = await boot();
    const checkCooling = () => checkLoad("chiller-001", "cooling_load_kw", "cooling_delivered_kw");
    run(240);
    const initial = read(B, "cooling_delivered_kw");
    expect(initial).toBeGreaterThan(15);
    runtime.triggerFault(B, "cooling_loss");
    run(450);
    expect(read(B, "coil_service_pu")).toBeWithin(0.49, 0.51);
    expect(read(B, "cooling_delivered_kw") / initial).toBeWithin(0.45, 0.55);
    checkCooling();
    run(1050);
    expect(read(B, "cooling_delivered_kw")).toBe(0);
    expect(read(B, "room_temperature")).toBeGreaterThan(23);
    expect(read(C, "cooling_delivered_kw")).toBeGreaterThan(15);
    checkCooling();
    command(B, "ResetFault");
    run(1500);
    expect(read(B, "cooling_delivered_kw")).toBeGreaterThan(15);
    expect(read(B, "room_temperature")).toBeWithin(19, 21);
    checkCooling();
  });

  for (const fault of ["humidifier_trip", "humidifier_failure"]) {
    test(`${fault} removes only the failed branch from the boiler until recovery`, async () => {
      const { read, run, runtime, command, checkLoad } = await boot();
      const heat = () => read(C, "humidification_request_kw");
      const checkSteam = () =>
        checkLoad("clean-steam-001", "heat_delivered_kw", "humidification_request_kw");
      run(240);
      expect(heat()).toBeGreaterThan(7);
      runtime.triggerFault(C, fault);
      run(600);
      expect(read(C, "humidifier_demand")).toBeGreaterThan(30);
      expect(read(C, "humidifier_output")).toBe(0);
      expect(heat()).toBe(0);
      expect(read(C, "relative_humidity")).toBeLessThan(37);
      expect(read(B, "humidification_request_kw")).toBeGreaterThan(5);
      checkSteam();
      command(C, "ResetFault");
      run(1500);
      expect(heat()).toBeGreaterThan(7);
      expect(read(C, "relative_humidity")).toBeWithin(42, 48);
      checkSteam();
    });
  }

  test("boiler tracks humidifier loads, loses humidity on shutdown and restores it on restart", async () => {
    const { read, run, command } = await boot();
    const boiler = "clean-steam-001";
    run(240);
    const heat = () => read(boiler, "heat_delivered_kw");
    const before = heat();
    expect(before).toBeWithin(20, 40);
    command(C, "SetHumiditySetpoint", { humidity_setpoint: 55 });
    run(60);
    expect(heat()).toBeGreaterThan(before + 3);
    const requested = [B, C, D, G].reduce(
      (sum, id) => sum + read(id, "humidification_request_kw"),
      0,
    );
    expect(Math.abs(heat() / requested - 1)).toBeLessThan(0.01);
    command(boiler, "Stop");
    run(1200);
    expect(heat()).toBe(0);
    expect(read(B, "relative_humidity")).toBeLessThan(33);
    expect(read(B, "rh_alarm_tag")).toBe(1);
    command(boiler, "Start");
    run(1500);
    expect(read(B, "relative_humidity")).toBeWithin(42, 48);
    expect(read(C, "relative_humidity")).toBeWithin(51, 59);
    expect(read(B, "rh_alarm_tag")).toBe(0);
  });

  test("rest limits wait 20 minutes after production and both size channels clear", async () => {
    const { scheduler, read, run, command } = await boot();
    scheduler.setTimeMultiplier(300);
    for (let i = 0; i < 191; i++) scheduler.tick();
    scheduler.setTimeMultiplier(1);
    const production = read(B, "cooling_request_kw");
    expect(read(B, "in_operation")).toBe(1);
    const shiftEnd = 16 * 3600;
    const elapsed = 60 + 191 * 300;
    run(shiftEnd - elapsed + 1180);
    expect(read(B, "particle_limit_0_5um")).toBe(352000);
    expect(read(B, "particle_limit_5um")).toBe(2930);
    run(40);
    expect(read(B, "cooling_request_kw")).toBeLessThan(production);
    for (const [id, fine, large] of [
      [B, 3520, 29],
      [C, 352000, 2930],
    ] as const) {
      expect(read(id, "particle_limit_0_5um")).toBe(fine);
      expect(read(id, "particle_limit_5um")).toBe(large);
      expect(read(id, "particle_count_0_5um")).toBeLessThan(fine);
      expect(read(id, "particle_count_5um")).toBeLessThan(large);
      expect(read(id, "particle_action_tag")).toBe(0);
    }
    const rooms = [B, C, D, G];
    for (const id of rooms) command(id, "Stop");
    run(900);
    for (const id of rooms) command(id, "Start");
    run(60);
    const recovery = () =>
      rooms.map((id) => {
        expect(read(id, "boundary_dp_pa")).toBeGreaterThan(5);
        expect(read(id, "particle_count_5um")).toBeLessThan(read(id, "particle_count_0_5um"));
        return read(id, "particle_count_0_5um") - read(id, "particle_target_0_5um");
      });
    const excess = recovery();
    run(120);
    const ratios = recovery().map((value, i) => value / (excess[i] ?? 0));
    for (const [i, ach] of [50, 25, 15, 12].entries()) {
      expect(ratios[i]).toBeCloseTo(Math.exp((-120 * ach) / 3600), 1);
    }
  }, 15000);

  test("an inverted B/C boundary alarms even though both corridor minima hold", async () => {
    const { read, run, command } = await boot();
    const before = read(B, "particle_count_0_5um");
    command(C, "SetPressureSetpoint", { pressure_setpoint: 45 });
    run(100);
    expect(read(B, "dp_alarm_tag")).toBe(0);
    run(60);
    expect(read(B, "differential_pressure")).toBeGreaterThan(30);
    expect(read(C, "differential_pressure")).toBeGreaterThan(40);
    expect(read(B, "dp_alarm_tag")).toBe(1);
    expect(read(B, "boundary_dp_pa")).toBeLessThan(-2);
    expect(read(B, "particle_count_0_5um")).toBeGreaterThan(before * 2);
    expect(read(C, "dp_alarm_tag")).toBe(0);
    command(C, "SetPressureSetpoint", { pressure_setpoint: 30 });
    run(200);
    expect(read(B, "dp_alarm_tag")).toBe(0);
    expect(read(B, "dp_excursion_count")).toBe(1);
  });
});
