import type { Engine } from "../../../packages/core/src/engine.ts";
import { stations } from "./campaign-ledger.ts";

const drive = "vfd-001";
const supply = "genset-001";
const air = "compressor-001";
const chiller = "chiller-001";
const machines = stations.filter((id) => id !== "conveyor-inspect");

export class Utilities {
  readonly ranges = new Map<string, { min: number; max: number }>();
  readonly kWh = new Map<string, number>();
  readonly grid: boolean;
  readonly essentialKw: number;
  peakKw = 0;
  meter: number;
  constructor(
    readonly engine: Engine,
    readonly openingMeter = 0,
  ) {
    this.meter = openingMeter;
    const gen = engine.graph.getNode(supply);
    this.grid = gen?.memberDefs.has("grid_kw") ?? false;
    this.essentialKw = this.grid ? Number(gen?.parameters["essential_kw"]) : 0;
  }

  read(id: string, key: string, high: number, low = 0) {
    const node = this.engine.graph.getNode(id);
    const value = node?.previousProcessValues.get(key);
    if (
      typeof value !== "number" ||
      !(value >= low && value <= high) ||
      !Number.isFinite(node?.members.get(key)?.value)
    )
      throw new Error(
        `Check ${id}.${key}: expected finite measurement and process value in [${low}, ${high}], got ${value}.`,
      );
    const name = `${id}.${key}`;
    const range = this.ranges.get(name);
    if (!range) this.ranges.set(name, { min: value, max: value });
    else {
      range.min = Math.min(range.min, value);
      range.max = Math.max(range.max, value);
    }
    return value;
  }

  integrate(id: string, kw: number) {
    this.kWh.set(id, (this.kWh.get(id) ?? 0) + kw / 3600);
    return kw;
  }

  sample() {
    const pressure = this.read(air, "header_pressure", 10);
    this.read(air, "discharge_flow", 150);
    this.read("pump-coolant", "flow_rate", 25);
    this.read(chiller, "supply_temp", 50, 1);
    this.read(chiller, "cooling_load_kw", 400);
    for (const mill of ["cnc-op10", "cnc-op20"]) {
      this.read(mill, "sump_temp", 70, 1);
      const demand = this.read(mill, "cooling_demand_kw", 30);
      this.read(mill, "cooling_delivered_kw", demand);
    }
    const output = this.integrate("driveOutput", this.read(drive, "output_power", 30));
    this.meter = this.read(drive, "energy_total", 500000, this.meter);
    let kw = this.integrate(chiller, this.read(chiller, "power_draw", 100)) + output;
    for (const id of machines) kw += this.integrate(id, this.read(id, "power_draw", 80));
    const compressorAmps = this.read(air, "motor_current", 100);
    const conveyorAmps = this.read("conveyor-inspect", "motor_current", 100);
    if (this.grid) {
      const kwPerAmp = (Math.sqrt(3) * 400 * 0.85) / 1000;
      kw += this.integrate("driveLoss", output * (1 / 0.97 - 1));
      kw += this.integrate("essential", this.essentialKw);
      kw += this.integrate(air, compressorAmps * kwPerAmp);
      kw += this.integrate("conveyor-inspect", conveyorAmps * kwPerAmp);
      this.integrate("grid", this.read(supply, "grid_kw", 500));
      this.integrate("standby", this.read(supply, "load_actual", 500));
      this.integrate("unserved", this.read(supply, "unserved_kw", 500));
    }
    this.peakKw = Math.max(this.peakKw, this.integrate("sampled", kw));
    return pressure;
  }

  report() {
    const energy = (key: string) => this.kWh.get(key) ?? 0;
    const driveMeterKWh = this.meter - this.openingMeter;
    const check = (label: string, actual: number, expected: number) => {
      if (!(Math.abs(actual - expected) <= expected * 0.01))
        throw new Error(`Reconcile ${label}: ${actual} vs ${expected} kWh (1% limit).`);
    };
    check("drive", driveMeterKWh, energy("driveOutput"));
    if (this.grid) check("site", energy("grid") + energy("standby"), energy("sampled"));
    return {
      scope: this.grid ? "site" : "direct kW channels only",
      kWh: Object.fromEntries(this.kWh),
      driveMeterKWh,
      peakKw: this.peakKw,
      ranges: Object.fromEntries(this.ranges),
    };
  }
}
