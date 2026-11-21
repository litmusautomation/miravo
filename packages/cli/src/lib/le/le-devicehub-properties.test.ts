import { describe, expect, test } from "bun:test";
import {
  buildLeDeviceHubDeviceProperties,
  keepDeclaredProperties,
} from "./le-devicehub-properties.ts";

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

  test("mqtt names the broker for both MQTT Client driver versions, with TLS off", () => {
    expect(buildLeDeviceHubDeviceProperties("mqtt", "miravo.host", 1883)).toEqual([
      { Key: "Address", Value: "miravo.host" },
      { Key: "BrokerAddress", Value: "miravo.host" },
      { Key: "Port", Value: "1883" },
      { Key: "EnableTLS", Value: "1" },
    ]);
  });
});

describe("keepDeclaredProperties", () => {
  const mqtt = buildLeDeviceHubDeviceProperties("mqtt", "miravo.host", 1883);

  test("sends only the broker field the Edge's MQTT Client driver declares", () => {
    const current = new Set(["Address", "Port", "EnableTLS", "ClientID"]);
    const older = new Set(["BrokerAddress", "Port", "SecurityMode"]);
    expect(keepDeclaredProperties(mqtt, current).map((p) => p.Key)).toEqual([
      "Address",
      "Port",
      "EnableTLS",
    ]);
    expect(keepDeclaredProperties(mqtt, older).map((p) => p.Key)).toEqual([
      "BrokerAddress",
      "Port",
    ]);
  });

  test("keeps every setting when the Edge reports no driver fields", () => {
    expect(keepDeclaredProperties(mqtt, undefined)).toEqual(mqtt);
    expect(keepDeclaredProperties(mqtt, new Set())).toEqual(mqtt);
  });
});
