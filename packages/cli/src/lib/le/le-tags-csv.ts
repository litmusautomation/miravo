/**
 * Litmus Edge DeviceHub tags CSV from exported devices; LE's CSV import matches columns by header name.
 */

import type { ProtocolName } from "@miravo/shared";
import type { DesiredTag } from "./le-apply.ts";
import { LE_DRIVER_NAMES } from "./le-drivers.ts";

interface LeCsvDevice {
  readonly id: string;
  readonly name: string;
  readonly assetId: string;
  readonly modelName: string;
  readonly protocol: ProtocolName;
  readonly registers: readonly { readonly id: string; readonly tag: DesiredTag }[];
}

/** LE DeviceHub CSV header — matches the real LE export format. */
const CSV_HEADER =
  "deviceId,deviceName,driverName,name,tagName,description,valueType,registerId,publishCoV,tagFormula,metaData,Retain,Qos,DB,address,count,pollingInterval,endianness";

export function buildTagsCSV(devices: readonly LeCsvDevice[]): string {
  const rows = [CSV_HEADER];
  for (const device of devices) {
    for (const reg of device.registers) {
      rows.push(buildCSVRow(device, reg));
    }
  }
  return `${rows.join("\n")}\n`;
}

function buildCSVRow(device: LeCsvDevice, reg: LeCsvDevice["registers"][number]): string {
  const { id: deviceId, name: deviceName, assetId, modelName, protocol } = device;
  const { tag, id: registerId } = reg;
  if (protocol === "sparkplug")
    throw new Error(
      "Sparkplug B is not supported by Litmus Edge export. Select opcua, modbus, mqtt or s7.",
    );
  const driverName = LE_DRIVER_NAMES[protocol];
  const propMap = new Map(tag.properties.map((p) => [p.Key, p.Value]));
  const metaData = buildTagMetaDataJson(tag, assetId, modelName);

  switch (protocol) {
    case "opcua":
      return [
        deviceId,
        esc(deviceName),
        esc(driverName),
        esc(tag.name), // OPC-UA NodeId
        esc(tag.tagName),
        "",
        tag.valueType,
        registerId,
        "false",
        "",
        metaData,
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ].join(",");

    case "modbus":
      return [
        deviceId,
        esc(deviceName),
        esc(driverName),
        "H", // Holding register
        esc(tag.tagName),
        "",
        tag.valueType,
        registerId,
        "false",
        "",
        metaData,
        "",
        "",
        "",
        propMap.get("address") ?? "0",
        "1",
        "1.0000000000",
        "AB CD",
      ].join(",");

    case "mqtt":
      return [
        deviceId,
        esc(deviceName),
        esc(driverName),
        esc(tag.name), // MQTT topic
        esc(tag.tagName),
        "",
        tag.valueType,
        registerId,
        "false",
        "",
        metaData,
        "Disable",
        "0",
        "",
        "",
        "",
        "",
        "",
      ].join(",");

    case "s7":
      return [
        deviceId,
        esc(deviceName),
        esc(driverName),
        esc(tag.name), // DB or DB(bit)
        esc(tag.tagName),
        "",
        tag.valueType,
        registerId,
        "false",
        "",
        metaData,
        "",
        "",
        propMap.get("DB") ?? "1",
        propMap.get("address") ?? "0",
        "1",
        "1.0000000000",
        "",
      ].join(",");

    default: {
      const _never: never = protocol;
      throw new Error(`Unknown protocol: ${_never}`);
    }
  }
}

function buildTagMetaDataJson(tag: DesiredTag, assetId: string, modelName: string): string {
  const meta: Record<string, string> = {
    uns_path: tag.unsPath,
    model: modelName,
    asset: assetId,
    access: tag.access,
  };
  if (tag.unit) meta["unit"] = tag.unit;
  if (tag.euRange) {
    meta["eu_range_min"] = String(tag.euRange[0]);
    meta["eu_range_max"] = String(tag.euRange[1]);
  }
  return esc(JSON.stringify(meta));
}

function esc(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}
