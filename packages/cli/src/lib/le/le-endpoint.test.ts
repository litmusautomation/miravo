import { describe, expect, test } from "bun:test";
import { parseExposedPorts, resolveSourceHost } from "./le-endpoint.ts";

describe("parseExposedPorts", () => {
  test("parses repeated protocol=port values", () => {
    expect(parseExposedPorts(["modbus=5502", "opcua=4841"])).toEqual({ modbus: 5502, opcua: 4841 });
  });

  test("returns undefined when no values", () => {
    expect(parseExposedPorts(undefined)).toBeUndefined();
    expect(parseExposedPorts([])).toBeUndefined();
  });

  test.each(["modbus", "modbus=abc", "modbus=0", "modbus=70000", "foo=1502"])(
    "rejects %s with actionable error",
    (value) => {
      expect(() => parseExposedPorts([value])).toThrow(/--exposed-port/);
    },
  );
});

describe("resolveSourceHost", () => {
  test.each([
    ["miravo.local", "chiller-001", "s7", "miravo.local"],
    ["{asset}.plant.internal", "chiller-001", "s7", "chiller-001.plant.internal"],
    ["{asset}.plant.internal", "pump_1", "mqtt", "mqtt.plant.internal"],
  ] as const)("%s for %s on %s dials %s", (sourceHostname, assetId, protocol, host) => {
    expect(resolveSourceHost(sourceHostname, assetId, protocol)).toBe(host);
  });

  test.each([
    ["{asset}.plant.internal", "pump_1"],
    ["{asset}.plant.internal", "-pump"],
    ["{asset}.plant.internal", "pump-"],
    ["{asset}.plant.internal", "a".repeat(64)],
    ["{asset}-plc.plant.internal", "a".repeat(63)],
    ["{asset}.plant_internal", "pump-001"],
  ])("refuses %s for asset %s, which is not a valid hostname", (sourceHostname, assetId) => {
    expect(() => resolveSourceHost(sourceHostname, assetId, "modbus")).toThrow(
      "is not a valid hostname",
    );
  });
});
