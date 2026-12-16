import { afterAll, describe, expect, test } from "bun:test";
import { bootKestrel, type KestrelRig } from "../kestrel-rig.ts";

/**
 * Kestrel's meters add up. The main power meter reads the sum of its five sub-meters plus its own
 * residual (lighting, offices), compared one tick apart after a stop takes loads off the plant;
 * each sub-meter reads its loads' power members plus its residual; the natural gas meter reads what
 * the boiler burns.
 *
 * Run: bun test tests/validation/physical/proveit-kestrel-pharma-meters.test.ts
 */

const SUB_METERS = [
  "blending-meter-01",
  "coating-meter-01",
  "packaging-meter-01",
  "building-meter-01",
  "utilities-meter-01",
] as const;
const MAIN_RESIDUAL_KW = 8;
const AMPS_TO_KW = (Math.sqrt(3) * 400 * 0.86) / 1000;

/** What each sub-meter sums: its machines' power members (kW), their current members (A) and its residual (kW). */
const SUB_METER_LOADS: ReadonlyMap<
  string,
  {
    readonly kw: readonly (readonly [string, string])[];
    readonly amps: readonly (readonly [string, string])[];
    readonly residual: number;
  }
> = new Map([
  [
    "blending-meter-01",
    {
      kw: [
        ["dispensing-booth-01", "power_kw"],
        ["kettle-01", "power_kw"],
        ["planetary-mixer-01", "planetary_power"],
        ["planetary-mixer-01", "disperser_power"],
        ["planetary-mixer-02", "planetary_power"],
        ["planetary-mixer-02", "disperser_power"],
      ],
      amps: [],
      residual: 2,
    },
  ],
  ["coating-meter-01", { kw: [["slot-die-coater-01", "power_kw"]], amps: [], residual: 2 }],
  [
    "packaging-meter-01",
    {
      kw: [
        ["die-cutter-01", "drive_power_kw"],
        ["pouching-machine-01", "power_kw"],
        ["cartoner-01", "power_kw"],
        ["case-packer-01", "power_kw"],
      ],
      amps: [],
      residual: 3,
    },
  ],
  [
    "building-meter-01",
    {
      kw: [
        ["curing-room-b-01", "power_draw"],
        ["curing-room-a-01", "power_draw"],
        ["air-handler-01", "power_draw"],
        ["env-monitor-01", "power_draw"],
        ["dock-counter-01", "power_kw"],
      ],
      amps: [],
      residual: 6,
    },
  ],
  [
    "utilities-meter-01",
    {
      kw: [
        ["process-chiller-01", "power_draw"],
        ["purified-water-01", "power_kw"],
      ],
      amps: [
        ["air-compressor-01", "motor_current"],
        ["air-compressor-02", "motor_current"],
      ],
      residual: 2,
    },
  ],
]);
const rigs: KestrelRig[] = [];

afterAll(async () => {
  await Promise.all(rigs.map((r) => r.close()));
});

describe("Kestrel power meters", () => {
  test("the main meter equals its sub-meters plus residual within 1 %, lag-aligned after a stop", async () => {
    const rig = await bootKestrel({ multiplier: 1 });
    rigs.push(rig);
    rig.tick(120);
    const power = (id: string) => rig.num(id, "power_kw");
    const before = power("main-power-meter-01");
    for (const id of [
      "planetary-mixer-01",
      "planetary-mixer-02",
      "die-cutter-01",
      "slot-die-coater-01",
    ])
      rig.engine.runtime.setMemberValue(rig.id(id), "run_command", false);
    rig.engine.runtime.setMemberValue(rig.id("process-chiller-01"), "run_command", false);

    const main: number[] = [];
    const subs: number[][] = [];
    const mixers: number[] = [];
    for (let t = 0; t < 120; t++) {
      rig.tick();
      main.push(power("main-power-meter-01"));
      subs.push(SUB_METERS.map(power));
      mixers.push(
        ["planetary-mixer-01", "planetary-mixer-02"]
          .flatMap((id) => [rig.num(id, "planetary_power"), rig.num(id, "disperser_power")])
          .reduce((a, b) => a + b, 0),
      );
    }
    // the stop took load off the plant: the meter reads it a few seconds later
    expect(main.at(-1) ?? before).toBeLessThan(before - 10);
    expect(mixers.at(-1)).toBe(0);
    for (let t = 1; t < main.length; t++) {
      const sum = (subs[t - 1] ?? []).reduce((a, b) => a + b, 0) + MAIN_RESIDUAL_KW;
      const reading = main[t] ?? 0;
      expect(Math.abs(reading - sum) / reading).toBeLessThan(0.01);
    }
  });

  test("cooling is charged once: a bigger coil load adds the chiller's electricity, not the rooms'", async () => {
    const rig = await bootKestrel({ multiplier: 1 });
    rigs.push(rig);
    rig.tick(600);
    const rooms = new Map([
      ["curing-room-a-01", 1.8],
      ["curing-room-b-01", 2.2],
    ]);
    const sample = (ticks: number) => {
      const out = { coil: 0, compressorKw: 0, chiller: 0 };
      for (let t = 0; t < ticks; t++) {
        rig.tick();
        for (const [id, fanKw] of rooms) {
          out.coil += rig.num(id, "cooling_delivered_kw") / ticks;
          // power_draw less its heater and fan is what a local compressor would add
          out.compressorKw +=
            (rig.num(id, "power_draw") -
              rig.num(id, "heater_output_kw") -
              (rig.num(id, "circulation_fan_speed") / 100) * fanKw) /
            ticks;
        }
        out.chiller += rig.num("process-chiller-01", "power_draw") / ticks;
      }
      return out;
    };
    const before = sample(300);
    rig.engine.runtime.setParameter(rig.id("curing-room-a-01"), "setpoint_c", 16);
    rig.tick(900);
    const after = sample(300);
    expect(after.coil - before.coil).toBeGreaterThan(2);
    expect(Math.abs(before.compressorKw)).toBeLessThan(0.2);
    expect(Math.abs(after.compressorKw)).toBeLessThan(0.2);
    expect(after.chiller - before.chiller).toBeGreaterThan(0.2);
  });

  test("each sub-meter reads its machines' power members plus a residual of lighting and plug loads", async () => {
    const rig = await bootKestrel({ multiplier: 1 });
    rigs.push(rig);
    rig.tick(300);
    const machinesOf = (spec: {
      readonly kw: readonly (readonly [string, string])[];
      readonly amps: readonly (readonly [string, string])[];
    }) =>
      spec.kw.reduce((sum, [asset, member]) => sum + rig.num(asset, member), 0) +
      AMPS_TO_KW * spec.amps.reduce((sum, [asset, member]) => sum + rig.num(asset, member), 0);
    const before = new Map<string, number>();
    for (let t = 0; t < 120; t++) {
      for (const [meter, spec] of SUB_METER_LOADS) before.set(meter, machinesOf(spec));
      rig.tick();
      for (const [meter, spec] of SUB_METER_LOADS) {
        const reading = rig.num(meter, "power_kw");
        // the meter reads the machines of this tick or the last, within the residual's +/-2 kW noise
        const gap = Math.min(
          Math.abs(reading - (machinesOf(spec) + spec.residual)),
          Math.abs(reading - ((before.get(meter) ?? 0) + spec.residual)),
        );
        expect(gap).toBeLessThan(3);
      }
    }
    expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
  });

  test("every machine draws power and the residual is a small share of each sub-meter", async () => {
    const rig = await bootKestrel({ multiplier: 1 });
    rigs.push(rig);
    rig.tick(300);
    for (const [meter, spec] of SUB_METER_LOADS) {
      for (const [asset, member] of [...spec.kw, ...spec.amps])
        expect(rig.num(asset, member)).toBeGreaterThanOrEqual(0);
      expect(spec.residual / rig.num(meter, "power_kw")).toBeLessThan(0.4);
    }
    for (const asset of [
      "dispensing-booth-01",
      "kettle-01",
      "slot-die-coater-01",
      "pouching-machine-01",
      "cartoner-01",
      "case-packer-01",
      "purified-water-01",
      "dock-counter-01",
    ])
      expect(rig.num(asset, "power_kw")).toBeGreaterThan(0.1);
  });
});

describe("Kestrel gas meter", () => {
  test("the gas meter matches what the boiler burns", async () => {
    const rig = await bootKestrel({ multiplier: 60 });
    rigs.push(rig);
    rig.tick(10);
    const metered0 = rig.num("gas-meter-01", "totalized_m3");
    const burned0 = rig.num("boiler-01", "fuel_consumed_total");
    const diffs: number[] = [];
    const boiler = rig.engine.runtime.getAsset(rig.id("boiler-01"));
    for (let t = 0; t < 120; t++) {
      rig.tick();
      // the meter binds the boiler's process value, so its sensor noise and outliers are not in the meter
      const fuelFlow = boiler?.previousProcessValues.get("fuel_flow");
      if (typeof fuelFlow !== "number") throw new Error("boiler fuel_flow has no process value");
      diffs.push(rig.num("gas-meter-01", "flow_m3h") - fuelFlow);
    }
    const metered = rig.num("gas-meter-01", "totalized_m3") - metered0;
    const burned = rig.num("boiler-01", "fuel_consumed_total") - burned0;
    expect(burned).toBeGreaterThan(3);
    expect(Math.abs(metered - burned) / burned).toBeLessThan(0.01);
    const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    expect(Math.abs(mean)).toBeLessThan(0.02);
  });

  test("the gas meter publishes no electrical readings", async () => {
    const rig = await bootKestrel({ multiplier: 1 });
    rigs.push(rig);
    rig.tick(30);
    for (const member of ["power_kw", "demand_kw", "energy_kwh", "mean_voltage_v", "frequency_hz"])
      expect(rig.num("gas-meter-01", member)).toBe(0);
  });
});
