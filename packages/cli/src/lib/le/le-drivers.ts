import type { ProtocolName } from "@miravo/shared";

/** Protocols Litmus Edge export supports, in reporting order. */
export const LE_PROTOCOL_ORDER: readonly ProtocolName[] = ["opcua", "modbus", "mqtt", "s7"];

/** Stable driver names per protocol. */
export const LE_DRIVER_NAMES: Record<Exclude<ProtocolName, "sparkplug">, string> = {
  opcua: "OPC UA Client Advanced",
  modbus: "Modbus TCP",
  mqtt: "MQTT Client",
  s7: "Siemens S7",
};

/** Fixed DeviceHub driver UUIDs per protocol for LE 4.x. */
export const LE_DRIVER_IDS: Record<Exclude<ProtocolName, "sparkplug">, string> = {
  opcua: "2372E68F-BA1B-46E9-BC07-E92CA006B377",
  modbus: "2AF1FA08-D638-11E9-BB65-2A2AE2DBCCE4",
  mqtt: "236E3A53-E133-48D6-96F4-D95E61C7592A",
  s7: "01E8B6CE-1D26-4215-8E4A-B5807F389E71",
};

export function getDriverName(protocol: ProtocolName): string {
  if (protocol === "sparkplug")
    throw new Error(
      "Sparkplug B is not supported by Litmus Edge export. Select opcua, modbus, mqtt or s7.",
    );
  return LE_DRIVER_NAMES[protocol];
}
