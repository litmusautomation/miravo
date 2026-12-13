import { afterAll, describe, expect, test } from "bun:test";
import { bootKestrel, type KestrelRig } from "../kestrel-rig.ts";

/**
 * Kestrel's machines follow what they are bound to: the curing rooms read the hold stage's rack
 * count, the kettle's fill draws from the purified water loop, the boiler fires for the kettle's
 * jacket, the coater's rack progress restarts on each rack the flow hands on, the dock counts what
 * the dock stage ships, both compressors share one air header (the lag unit stays unloaded while
 * the lead holds it) and the chiller carries the cooling its consumers draw.
 *
 * Run: bun test tests/validation/physical/proveit-kestrel-pharma-bindings.test.ts
 */

const rigs: KestrelRig[] = [];
const boot = async (multiplier = 1): Promise<KestrelRig> => {
  const rig = await bootKestrel({ multiplier });
  rigs.push(rig);
  return rig;
};

afterAll(async () => {
  await Promise.all(rigs.map((r) => r.close()));
});

describe("Kestrel flow-member bindings", () => {
  test("each curing room reports the racks its hold stage holds", async () => {
    const rig = await boot();
    rig.tick(30);
    for (const room of ["curing-room-b-01", "curing-room-a-01"]) {
      expect(rig.num(room, "racks_occupied")).toBe(rig.num(room, "units_held"));
    }
    expect(rig.num("curing-room-b-01", "racks_occupied")).toBe(23);
    expect(rig.num("curing-room-a-01", "racks_occupied")).toBe(11);
  });

  test("the boiler fires above its minimum only while the kettle jacket draws heat", async () => {
    const rig = await boot();
    rig.tick(120);
    const heating = rig.num("boiler-01", "firing_rate");
    expect(rig.num("kettle-01", "jacket_heat_kw")).toBeGreaterThan(20);
    expect(heating).toBeGreaterThan(24);
    rig.tick(2000);
    expect(rig.num("kettle-01", "jacket_heat_kw")).toBeLessThan(3);
    expect(rig.num("boiler-01", "firing_rate")).toBeLessThan(22);
    expect(rig.num("boiler-01", "firing_rate")).toBeGreaterThanOrEqual(20);
  });

  test("the coater winds the roll the cutter unwinds, and its web speed fits the flow's coating cycle", async () => {
    const rig = await boot();
    rig.tick(5);
    const parameters = (name: string) => {
      const asset = rig.engine.runtime.getAsset(rig.id(name));
      if (!asset) throw new Error(`No asset ${name}`);
      return (key: string): number => {
        const v = asset.parameters[key];
        if (typeof v !== "number") throw new Error(`${name} parameter ${key} is not numeric`);
        return v;
      };
    };
    const coater = parameters("slot-die-coater-01");
    const cutter = parameters("die-cutter-01");
    // each asset's parameters vary 2 % around the template's values
    expect(Math.abs(coater("core_diameter_mm") / cutter("core_diameter_mm") - 1)).toBeLessThan(
      0.05,
    );
    expect(Math.abs(coater("roll_length_m") / cutter("roll_length_m") - 1)).toBeLessThan(0.05);
    const wound = Math.sqrt(
      coater("core_diameter_mm") ** 2 +
        (4000 * coater("web_thickness_mm") * coater("roll_length_m")) / Math.PI,
    );
    expect(Math.abs(wound / cutter("full_diameter_mm") - 1)).toBeLessThan(0.06);
    // ten rolls of web at the line speed take the flow's coating cycle
    const rackSeconds = (10 * coater("roll_length_m") * 60) / coater("line_speed_m_min");
    expect(Math.abs(rackSeconds - rig.num("slot-die-coater-01", "ideal_cycle_time"))).toBeLessThan(
      0.06 * rackSeconds,
    );
  });
});

describe("Kestrel compressed air", () => {
  test("both compressors load and unload on one header and the lag unit stays unloaded", async () => {
    const rig = await boot();
    rig.tick(5);
    let leadLoaded = 0;
    let leadTransitions = 0;
    let previous = rig.num("air-compressor-01", "compressor_load_tag");
    const low: number[] = [];
    for (let t = 0; t < 3600; t++) {
      rig.tick();
      const header = rig.num("air-system-01", "header_pressure");
      low.push(header);
      expect(rig.num("air-compressor-01", "header_pressure")).toBeGreaterThan(header - 0.8);
      expect(rig.num("air-compressor-01", "header_pressure")).toBeLessThan(header + 0.8);
      expect(rig.num("air-compressor-02", "compressor_load_tag")).toBe(0);
      const load = rig.num("air-compressor-01", "compressor_load_tag");
      leadLoaded += load;
      if (load !== previous) leadTransitions++;
      previous = load;
    }
    expect(Math.min(...low)).toBeGreaterThan(7.3);
    expect(Math.max(...low)).toBeLessThan(8.8);
    expect(leadLoaded / 3600).toBeGreaterThan(0.1);
    expect(leadLoaded / 3600).toBeLessThan(0.6);
    expect(leadTransitions).toBeGreaterThanOrEqual(6);
    expect(rig.num("case-packer-01", "air_supply_bar")).toBeGreaterThan(7);
  });

  test("the air system's demand is the pneumatic machines' draw plus leak and drain", async () => {
    const rig = await boot();
    rig.tick(60);
    const machines = ["slot-die-coater-01", "pouching-machine-01", "cartoner-01", "case-packer-01"]
      .map((id) => rig.num(id, "air_demand_cfm"))
      .reduce((a, b) => a + b, 0);
    const system = "air-system-01";
    expect(machines).toBeGreaterThan(10);
    // the readings carry sensor noise of a few hundredths of a cfm
    expect(
      Math.abs(
        rig.num(system, "total_demand_cfm") -
          (rig.num(system, "machine_demand_cfm") +
            rig.num(system, "leak_flow") +
            rig.num(system, "drain_flow")),
      ),
    ).toBeLessThan(0.5);
    expect(Math.abs(rig.num(system, "machine_demand_cfm") - machines)).toBeLessThan(3);
  });
});

describe("Kestrel chilled water", () => {
  test("the chiller carries the cooling its mixer jackets and curing rooms draw", async () => {
    const rig = await boot();
    rig.tick(600);
    const consumers = () =>
      ["planetary-mixer-01", "planetary-mixer-02"]
        .map((id) => rig.num(id, "jacket_cooling_kw"))
        .concat(
          ["curing-room-b-01", "curing-room-a-01"].map((id) => rig.num(id, "cooling_delivered_kw")),
        )
        .reduce((a, b) => a + b, 0);
    let peak = 0;
    for (let t = 0; t < 2400; t++) {
      const before = consumers();
      rig.tick();
      const load = rig.num("process-chiller-01", "cooling_load_kw");
      peak = Math.max(peak, load);
      // the chiller reads its consumers one tick behind and its load carries a 3 % meter step
      expect(Math.min(Math.abs(load - consumers()), Math.abs(load - before))).toBeLessThan(2.5);
    }
    expect(peak).toBeGreaterThan(5);
    expect(rig.num("process-chiller-01", "cooling_load_pu")).not.toBeCloseTo(0.5, 1);
  });
});
