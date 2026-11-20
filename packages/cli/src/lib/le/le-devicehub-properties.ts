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
        { Key: "BrokerAddress", Value: sourceHostname },
        { Key: "Port", Value: String(endpointPort) },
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
