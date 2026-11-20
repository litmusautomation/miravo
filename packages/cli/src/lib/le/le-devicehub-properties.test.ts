import { describe, expect, test } from "bun:test";
import { buildLeDeviceHubDeviceProperties } from "./le-devicehub-properties.ts";

describe("buildLeDeviceHubDeviceProperties", () => {
  test("modbus uses zero-based addressing, networkAddress, networkPort, and stationId", () => {
    const props = buildLeDeviceHubDeviceProperties("modbus", "10.0.0.50", 1502);
    expect(props.map((p) => [p.Key, p.Value])).toEqual([
      ["Zero-Based Addressing", "1"],
      ["networkAddress", "10.0.0.50"],
      ["networkPort", "1502"],
      ["stationId", "0"],
    ]);
  });

  test("opcua uses LE PascalCase keys and numeric security enum values", () => {
    expect(buildLeDeviceHubDeviceProperties("opcua", "miravo.host", 4840)).toEqual([
      { Key: "ServerURL", Value: "opc.tcp://miravo.host:4840" },
      { Key: "SecurityPolicy", Value: "0" },
      { Key: "SecurityMode", Value: "0" },
    ]);
  });

  test("mqtt uses LE PascalCase keys: BrokerAddress and Port", () => {
    expect(buildLeDeviceHubDeviceProperties("mqtt", "miravo.host", 1883)).toEqual([
      { Key: "BrokerAddress", Value: "miravo.host" },
      { Key: "Port", Value: "1883" },
    ]);
  });
});
