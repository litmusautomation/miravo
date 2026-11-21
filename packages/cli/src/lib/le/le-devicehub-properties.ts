/** Key/value pairs for Litmus Edge device `settings` (apply + offline template export). */

import type { ProtocolName } from "@miravo/shared";

export function buildLeDeviceHubDeviceProperties(
  protocol: ProtocolName,
  sourceHostname: string,
  endpointPort: number,
): readonly { Key: string; Value: string }[] {
  switch (protocol) {
    case "opcua":
      return [
        { Key: "ServerURL", Value: `opc.tcp://${sourceHostname}:${endpointPort}` },
        { Key: "SecurityPolicy", Value: "0" },
        { Key: "SecurityMode", Value: "0" },
      ];
    case "modbus":
      return [
        { Key: "Zero-Based Addressing", Value: "1" },
        { Key: "networkAddress", Value: sourceHostname },
        { Key: "networkPort", Value: String(endpointPort) },
        { Key: "stationId", Value: "0" },
      ];
    case "mqtt":
      return [
        // MQTT Client driver versions name the broker field differently; apply keeps the declared one.
        { Key: "Address", Value: sourceHostname },
        { Key: "BrokerAddress", Value: sourceHostname },
        { Key: "Port", Value: String(endpointPort) },
        // The MQTT Client driver reads EnableTLS inverted: "1" turns TLS off.
        { Key: "EnableTLS", Value: "1" },
      ];
    case "s7":
      // Slot 1 is the S7-1200/1500 convention (rack 0).
      return [
        { Key: "networkAddress", Value: sourceHostname },
        { Key: "networkPort", Value: String(endpointPort) },
        { Key: "slotNumber", Value: "1" },
      ];
    case "sparkplug":
      throw new Error(
        "Sparkplug B is not supported by Litmus Edge export. Select opcua, modbus, mqtt or s7.",
      );
    default: {
      const _never: never = protocol;
      throw new Error(`Unknown protocol: ${_never}`);
    }
  }
}

/** Keeps the settings the device's driver declares; all of them when the driver declares none. */
export function keepDeclaredProperties(
  properties: readonly { Key: string; Value: string }[],
  declared: ReadonlySet<string> | undefined,
): readonly { Key: string; Value: string }[] {
  if (declared === undefined || declared.size === 0) return properties;
  return properties.filter((p) => declared.has(p.Key));
}
