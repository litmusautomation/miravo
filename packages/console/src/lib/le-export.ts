const LE_DRIVER: Readonly<Record<string, string>> = {
  mqtt: "MQTT Client",
  opcua: "OPC UA Client Advanced",
  modbus: "Modbus TCP",
  s7: "Siemens S7",
};

/** OPC UA: map Miravo data types to LE OPC UA Client Advanced value types. */
const OPCUA_VALUE_TYPE: Readonly<Record<string, string>> = {
  Boolean: "bool",
  Int32: "int32",
  UInt16: "uint16",
  UInt32: "uint32",
  Float: "float32",
  Double: "float64",
  String: "string",
};

/** Modbus: map Miravo register encodings to LE Modbus TCP value types. */
const MODBUS_VALUE_TYPE: Readonly<Record<string, string>> = {
  float32: "float32",
  int32: "int32",
  uint32: "uint32",
  uint16: "word",
  boolean: "word",
};

/** S7: map Miravo data types to LE Siemens S7 DB value types. */
const S7_VALUE_TYPE: Readonly<Record<string, string>> = {
  Boolean: "bool",
  Int32: "dint",
  UInt16: "uint",
  UInt32: "udint",
  Float: "real",
  Double: "lreal",
  String: "string",
};

// LE DeviceHub CSV header — matches real LE export format.

const LE_CSV_HEADER =
  "deviceId,deviceName,driverName,name,tagName,description,valueType,registerId,publishCoV,tagFormula,metaData,Retain,Qos,DB,address,count,pollingInterval,endianness";

export interface ManifestTag {
  readonly asset: string;
  readonly browsePath: string;
  readonly member: string;
  readonly model: string;
  readonly dataType: string;
  readonly unit?: string;
  readonly euRange?: readonly [number, number];
  readonly access: string;
  readonly kind: "variable" | "property";
  readonly protocols: Record<string, Record<string, unknown>>;
}

/**
 * Generate a Litmus Edge DeviceHub CSV string from manifest tags.
 *
 * deviceName is used as-is for all protocols — each row carries its own
 * driverName so LE can distinguish protocols within the same device.
 */
export function generateLeCsv(
  tags: readonly ManifestTag[],
  deviceName: string,
  protocols: readonly string[],
): string {
  const rows: string[] = [LE_CSV_HEADER];

  for (const protocol of protocols) {
    if (protocol === "sparkplug")
      throw new Error(
        "Sparkplug B is not supported by Litmus Edge export. Select OPC UA, Modbus, MQTT or Siemens S7.",
      );
    const driverName = LE_DRIVER[protocol] ?? protocol;

    for (const tag of tags) {
      const protocolData = tag.protocols[protocol];
      if (!protocolData) continue;

      rows.push(
        buildRow(protocol, {
          deviceName,
          driverName,
          memberName: tag.member,
          browsePath: tag.browsePath,
          dataType: tag.dataType,
          protocolData,
          unit: tag.unit,
          euRange: tag.euRange,
          model: tag.model,
          asset: tag.asset,
          access: tag.access,
        }),
      );
    }
  }

  return `${rows.join("\n")}\n`;
}

interface RowInput {
  readonly deviceName: string;
  readonly driverName: string;
  readonly memberName: string;
  readonly browsePath: string;
  readonly dataType: string;
  readonly protocolData: Record<string, unknown> | undefined;
  readonly unit?: string;
  readonly euRange?: readonly [number, number];
  readonly model: string;
  readonly asset: string;
  readonly access: string;
}

function buildRow(protocol: string, input: RowInput): string {
  switch (protocol) {
    case "mqtt":
      return buildMqttRow(input);
    case "opcua":
      return buildOpcuaRow(input);
    case "modbus":
      return buildModbusRow(input);
    case "s7":
      return buildS7Row(input);
    default: {
      const _exhaustive: never = protocol as never;
      throw new Error(`Unsupported LE export protocol: "${_exhaustive}"`);
    }
  }
}

function buildMqttRow(input: RowInput): string {
  const topic =
    typeof input.protocolData?.["topic"] === "string"
      ? input.protocolData["topic"]
      : `${input.browsePath}/${input.memberName}`;

  return [
    "",
    esc(input.deviceName),
    esc(input.driverName),
    esc(topic), // name = MQTT topic
    esc(input.memberName),
    "",
    "string", // valueType — MQTT is always string
    "",
    "false",
    "",
    buildMetaData(input),
    "Disable",
    "0",
    "",
    "",
    "",
    "",
    "",
  ].join(",");
}

function buildOpcuaRow(input: RowInput): string {
  const nodeId =
    typeof input.protocolData?.["nodeId"] === "string"
      ? input.protocolData["nodeId"]
      : `ns=1;s=${input.browsePath}/${input.memberName}`;
  const valueType = OPCUA_VALUE_TYPE[input.dataType] ?? "string";

  return [
    "",
    esc(input.deviceName),
    esc(input.driverName),
    esc(nodeId), // name = OPC UA NodeId
    esc(input.memberName),
    "",
    valueType,
    "",
    "false",
    "",
    buildMetaData(input),
    "",
    "",
    "",
    "",
    "",
    "",
    "",
  ].join(",");
}

function buildModbusRow(input: RowInput): string {
  const registerType = String(input.protocolData?.["registerType"] ?? "");
  const valueType = MODBUS_VALUE_TYPE[registerType] ?? modbusValueTypeFromDataType(input.dataType);
  const address = input.protocolData?.["address"];

  return [
    "",
    esc(input.deviceName),
    esc(input.driverName),
    "H", // name = Holding register
    esc(input.memberName),
    "",
    valueType,
    "",
    "false",
    "",
    buildMetaData(input),
    "",
    "",
    "",
    typeof address === "number" ? String(address) : "0",
    "1", // LE value count; valueType controls register width
    "1.0000000000",
    "AB CD", // endianness (big-endian — matches Miravo Modbus)
  ].join(",");
}

function buildS7Row(input: RowInput): string {
  const dbNumber = input.protocolData?.["dbNumber"];
  const byteOffset = input.protocolData?.["byteOffset"];
  if (typeof dbNumber !== "number" || typeof byteOffset !== "number")
    throw new Error(
      `Missing runtime S7 address for "${input.asset}/${input.memberName}". Re-export after the S7 adapter has started.`,
    );
  const bit = input.dataType === "Boolean";

  return [
    "",
    esc(input.deviceName),
    esc(input.driverName),
    bit ? "DB(bit)" : "DB", // name = S7 area
    esc(input.memberName),
    "",
    S7_VALUE_TYPE[input.dataType] ?? "lreal",
    "",
    "false",
    "",
    buildMetaData(input),
    "",
    "",
    String(dbNumber),
    String(bit ? byteOffset * 10 : byteOffset), // address; DB(bit) is byte * 10 + bit
    "1",
    "1.0000000000", // pollingInterval in seconds
    "",
  ].join(",");
}

function modbusValueTypeFromDataType(dataType: string): string {
  switch (dataType) {
    case "Double":
    case "Float":
      return "float32";
    case "Int32":
      return "int32";
    case "UInt32":
      return "uint32";
    case "Boolean":
    case "UInt16":
      return "word";
    default:
      return "float32";
  }
}

function esc(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Build the LE metaData JSON cell from Miravo tag metadata. */
function buildMetaData(input: RowInput): string {
  const unsPath = input.browsePath ? `${input.browsePath}/${input.memberName}` : input.memberName;

  const meta: Record<string, unknown> = {
    uns_path: unsPath,
    model: input.model,
    asset: input.asset,
    access: input.access,
  };

  if (input.unit != null) meta["unit"] = input.unit;
  if (input.euRange != null) {
    meta["eu_range_min"] = String(input.euRange[0]);
    meta["eu_range_max"] = String(input.euRange[1]);
  }

  return esc(JSON.stringify(meta));
}
