import type { MemberDataType, MemberScalar } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";

/** Modbus register encoding type. */
export type ModbusEncoding = "float32" | "int32" | "uint32" | "uint16" | "boolean";

/** Register allocation info for a single Miravo member. */
export interface RegisterTypeInfo {
  readonly encoding: ModbusEncoding;
  /** Number of 16-bit Modbus registers consumed. */
  readonly registerCount: 1 | 2;
}

/**
 * Map a Miravo `MemberDataType` to its Modbus register encoding.
 * Returns `null` for `"String"` (Modbus has no native string support).
 */
export function dataTypeToModbus(dataType: MemberDataType): RegisterTypeInfo | null {
  switch (dataType) {
    case "Double":
    case "Float":
      return { encoding: "float32", registerCount: 2 };
    case "Int32":
      return { encoding: "int32", registerCount: 2 };
    case "UInt16":
      return { encoding: "uint16", registerCount: 1 };
    case "UInt32":
      return { encoding: "uint32", registerCount: 2 };
    case "Boolean":
      return { encoding: "boolean", registerCount: 1 };
    case "String":
      return null;
    default: {
      const _exhaustive: never = dataType;
      throw new MiravoError(
        `Unhandled Miravo data type: ${_exhaustive as string}`,
        "Use a supported data type (Boolean, Double, Float, Int32, UInt16, UInt32, String).",
      );
    }
  }
}

/** Write a Miravo value into a Buffer at the given byte offset using the specified encoding. */
export function writeToBuffer(
  buffer: Buffer,
  byteOffset: number,
  value: MemberScalar,
  encoding: ModbusEncoding,
): void {
  switch (encoding) {
    case "float32":
      buffer.writeFloatBE(Number(value), byteOffset);
      break;
    case "int32":
      buffer.writeInt32BE(Number(value), byteOffset);
      break;
    case "uint32":
      buffer.writeUInt32BE(Number(value), byteOffset);
      break;
    case "uint16":
      buffer.writeUInt16BE(Number(value), byteOffset);
      break;
    case "boolean":
      buffer.writeUInt16BE(value ? 1 : 0, byteOffset);
      break;
    default: {
      const _exhaustive: never = encoding;
      throw new MiravoError(
        `Unhandled Modbus encoding: ${_exhaustive as string}`,
        "Use a supported encoding (float32, int16, int32, uint16, boolean).",
      );
    }
  }
}

/** Read a value from a Buffer at the given byte offset using the specified encoding. */
export function readFromBuffer(
  buffer: Buffer,
  byteOffset: number,
  encoding: ModbusEncoding,
): number | boolean {
  switch (encoding) {
    case "float32":
      return buffer.readFloatBE(byteOffset);
    case "int32":
      return buffer.readInt32BE(byteOffset);
    case "uint32":
      return buffer.readUInt32BE(byteOffset);
    case "uint16":
      return buffer.readUInt16BE(byteOffset);
    case "boolean":
      return buffer.readUInt16BE(byteOffset) !== 0;
    default: {
      const _exhaustive: never = encoding;
      throw new MiravoError(
        `Unhandled Modbus encoding: ${_exhaustive as string}`,
        "Use a supported encoding (float32, int16, int32, uint16, boolean).",
      );
    }
  }
}
