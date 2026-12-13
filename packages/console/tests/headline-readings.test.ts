import { describe, expect, test } from "bun:test";
import type { ModelSchema } from "@miravo/shared";
import { inspectorReadings } from "../src/floor/ui/inspector-readings";
import { headlineReadings } from "../src/lib/headline-readings";

type Member = ModelSchema["members"][string];

function member(over: Partial<Member>): Member {
  return {
    kind: "variable",
    dataType: "Double",
    access: "read",
    unit: "bar",
    euRange: [0, 6],
    default: 0,
    ...over,
  };
}

function schema(members: Record<string, Member>): ModelSchema {
  return {
    name: "pump",
    description: null,
    parameters: {},
    members,
    methods: {},
    faults: [],
    lifecycle: null,
  };
}

describe("floor inspector", () => {
  test("switchgear readings without engineering limits still show unserved power", () => {
    const power = member({ unit: "kW", euRange: null });
    const gear = {
      ...schema({ grid_kw: power, generation_kw: power, unserved_kw: power }),
      name: "automatic-switchgear",
    };
    const readings = inspectorReadings(gear, ["grid_kw", "generation_kw", "unserved_kw"]);
    expect(readings[2]).toEqual({ member: "unserved_kw", unit: "kW", range: null });
  });

  test("tank level and flows come before internal calculations", () => {
    const rate = member({ unit: "L/s", euRange: null });
    const tank = schema({
      elapsed_s: member({ unit: "s" }),
      leak_lps: rate,
      inflow_rate: rate,
      outflow_rate: rate,
      level_percent: member({ unit: "%" }),
    });
    const readings = inspectorReadings({ ...tank, name: "storage-tank" }, [
      "level_percent",
      "inflow_rate",
      "outflow_rate",
    ]);
    expect(readings.slice(0, 3).map((r) => r.member)).toEqual([
      "level_percent",
      "inflow_rate",
      "outflow_rate",
    ]);
  });

  test("a shared meter schema only shows readings for the installed medium", () => {
    const meter = {
      ...schema({
        power_kw: member({ unit: "kW" }),
        flow_m3h: member({ unit: "m3/h" }),
        totalized_m3: member({ unit: "m3" }),
        gas_pressure_mbar: member({ unit: "mbar" }),
        gas_temperature_degc: member({ unit: "degC" }),
      }),
      name: "utility-meter",
    };
    const units = (gas: number) =>
      inspectorReadings(meter, ["power_kw", "flow_m3h"], gas).map((r) => r.unit);
    expect(units(1)).toEqual(["m3/h", "m3", "mbar", "degC"]);
    expect(units(0)).toEqual(["kW"]);
  });
});

describe("headlineReadings", () => {
  test("picks the first read-only measurements with a unit and a range", () => {
    const readings = headlineReadings(
      schema({
        serial_number: member({ kind: "property", dataType: "String", unit: null }),
        speed_command: member({ access: "readwrite", unit: "rpm", euRange: [0, 3600] }),
        speed_reference: member({ unit: "rpm", euRange: [0, 3600] }),
        header_pressure_target: member({ unit: "bar", euRange: [0, 10] }),
        running: member({ dataType: "Boolean", unit: null, euRange: null }),
        speed_feedback: member({ unit: "rpm", euRange: [0, 1850] }),
        vibration: member({ unit: "mm/s", euRange: null }),
        discharge_pressure: member({}),
        flow_rate: member({ unit: "m3/h", euRange: [0, 200] }),
      }),
    );
    expect(readings).toEqual([
      { member: "speed_feedback", unit: "rpm", min: 0, max: 1850 },
      { member: "discharge_pressure", unit: "bar", min: 0, max: 6 },
    ]);
  });

  test("physical units come before per-unit signals", () => {
    const readings = headlineReadings(
      schema({
        pump_tag: member({ unit: "pu", euRange: [0, 1] }),
        firing_rate: member({ unit: "%", euRange: [0, 100] }),
        load_factor: member({ unit: "pu", euRange: [0, 1.2] }),
      }),
    );
    expect(readings.map((r) => r.member)).toEqual(["firing_rate", "pump_tag"]);
  });

  test("no schema yet means no readings", () => {
    expect(headlineReadings(undefined)).toEqual([]);
  });
});
