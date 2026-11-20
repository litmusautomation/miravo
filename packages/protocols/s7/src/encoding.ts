import type { MemberDataType, MemberScalar } from "@miravo/shared";

export const STRING_MAX_LENGTH = 254;

export function byteLength(type: MemberDataType): number {
  switch (type) {
    case "Boolean":
      return 1;
    case "UInt16":
      return 2;
    case "Int32":
    case "UInt32":
    case "Float":
      return 4;
    case "Double":
      return 8;
    case "String":
      return STRING_MAX_LENGTH + 2;
  }
}

/** Siemens S7 scalar representation: big endian, BOOL in bit 0, STRING[254] Latin-1. */
export function encode(type: MemberDataType, value: MemberScalar): Buffer {
  const bytes = Buffer.alloc(byteLength(type));
  if (type === "Boolean") {
    if (typeof value !== "boolean") throw new Error("S7 BOOL requires a boolean.");
    bytes[0] = value ? 1 : 0;
  } else if (type === "String") {
    if (
      typeof value !== "string" ||
      value.length > STRING_MAX_LENGTH ||
      [...value].some((c) => c.charCodeAt(0) > 255)
    ) {
      throw new Error(
        "S7 STRING requires at most 254 Latin-1 characters. Shorten the value or use MQTT/OPC UA for Unicode.",
      );
    }
    bytes[0] = STRING_MAX_LENGTH;
    bytes[1] = value.length;
    bytes.write(value, 2, "latin1");
  } else {
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error("S7 numeric values must be finite numbers.");
    switch (type) {
      case "Int32":
        if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
          throw new Error("Invalid S7 DINT.");
        bytes.writeInt32BE(value);
        break;
      case "UInt16":
        if (!Number.isInteger(value) || value < 0 || value > 65535)
          throw new Error("Invalid S7 WORD.");
        bytes.writeUInt16BE(value);
        break;
      case "UInt32":
        if (!Number.isInteger(value) || value < 0 || value > 4294967295)
          throw new Error("Invalid S7 DWORD.");
        bytes.writeUInt32BE(value);
        break;
      case "Float":
        bytes.writeFloatBE(value);
        if (!Number.isFinite(bytes.readFloatBE()))
          throw new Error("S7 REAL exceeds float32 range.");
        break;
      case "Double":
        bytes.writeDoubleBE(value);
        break;
    }
  }
  return bytes;
}

export function decode(type: MemberDataType, bytes: Buffer): MemberScalar {
  if (bytes.length !== byteLength(type)) throw new Error("S7 writes must cover a complete scalar.");
  switch (type) {
    case "Boolean":
      if (bytes[0] !== 0 && bytes[0] !== 1) throw new Error("S7 BOOL accepts only 0 or 1.");
      return bytes[0] === 1;
    case "Int32":
      return bytes.readInt32BE();
    case "UInt16":
      return bytes.readUInt16BE();
    case "UInt32":
      return bytes.readUInt32BE();
    case "Float":
      return bytes.readFloatBE();
    case "Double":
      return bytes.readDoubleBE();
    case "String": {
      const count = bytes[1] ?? 0;
      if (bytes[0] !== STRING_MAX_LENGTH || count > STRING_MAX_LENGTH)
        throw new Error("S7 STRING header must declare capacity 254 and a valid length.");
      return bytes.toString("latin1", 2, 2 + count);
    }
  }
}
