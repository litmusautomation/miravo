import { describe, expect, test } from "bun:test";
import type { ModelSchema } from "@miravo/shared";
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
  return { name: "pump", description: null, parameters: {}, members } as ModelSchema;
}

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
