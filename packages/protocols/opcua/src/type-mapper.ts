import type { MemberAccess, MemberDataType } from "@miravo/shared";
import {
  ENGINEERING_UNIT_DESCRIPTIONS,
  MiravoError,
  normalizeEngineeringUnit,
} from "@miravo/shared";
import { EUInformation } from "node-opcua-types";
import { DataType, Variant } from "node-opcua-variant";

const OPC_UA_UNITS_NAMESPACE_URI = "http://www.opcfoundation.org/UA/units/un/cefact";
const UNKNOWN_UNIT_ID = 0;

interface UnitMapping {
  readonly normalizedUnit: string;
  readonly description: string;
  readonly unitId: number;
}

const UNIT_MAPPINGS: ReadonlyMap<string, UnitMapping> = new Map(
  [...ENGINEERING_UNIT_DESCRIPTIONS].map(([normalizedUnit, description]) => [
    normalizedUnit.toLowerCase(),
    {
      normalizedUnit,
      description,
      unitId: UNKNOWN_UNIT_ID,
    },
  ]),
);

function stringifyUnsupportedValue(value: unknown): string {
  try {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined) {
      return serialized;
    }
  } catch {}

  return String(value);
}

function inferValueVariant(value: unknown): Variant {
  switch (typeof value) {
    case "number":
      return new Variant({ dataType: DataType.Double, value });
    case "string":
      return new Variant({ dataType: DataType.String, value });
    case "boolean":
      return new Variant({ dataType: DataType.Boolean, value });
    default:
      return new Variant({
        dataType: DataType.String,
        value: stringifyUnsupportedValue(value),
      });
  }
}

function unitToEUInformation(unit: string | undefined): EUInformation | undefined {
  if (unit === undefined) {
    return undefined;
  }

  const rawUnit = unit.trim();
  if (rawUnit.length === 0) {
    return undefined;
  }

  const normalizedUnit = normalizeEngineeringUnit(rawUnit);
  const mappedUnit = UNIT_MAPPINGS.get((normalizedUnit ?? rawUnit).toLowerCase());
  const displayName = normalizedUnit ?? mappedUnit?.normalizedUnit ?? rawUnit;
  const description = mappedUnit?.description ?? rawUnit;

  return new EUInformation({
    namespaceUri: OPC_UA_UNITS_NAMESPACE_URI,
    unitId: mappedUnit?.unitId ?? UNKNOWN_UNIT_ID,
    displayName,
    description,
  });
}

const ACCESS_LEVEL_CURRENT_READ = 1;
const ACCESS_LEVEL_CURRENT_WRITE = 2;

function dataTypeToOPCUA(dataType: MemberDataType): DataType {
  switch (dataType) {
    case "Boolean":
      return DataType.Boolean;
    case "Double":
      return DataType.Double;
    case "Float":
      return DataType.Float;
    case "Int32":
      return DataType.Int32;
    case "UInt16":
      return DataType.UInt16;
    case "UInt32":
      return DataType.UInt32;
    case "String":
      return DataType.String;
    default: {
      const _exhaustive: never = dataType;
      throw new MiravoError(
        `Unhandled Miravo data type: ${_exhaustive}`,
        "Use a supported data type (Boolean, Double, Float, Int32, UInt16, UInt32, String).",
      );
    }
  }
}

function memberValueToVariant(value: number | string | boolean, dataType: MemberDataType): Variant {
  return new Variant({ dataType: dataTypeToOPCUA(dataType), value });
}

function accessToAccessLevel(access: MemberAccess): number {
  switch (access) {
    case "read":
      return ACCESS_LEVEL_CURRENT_READ;
    case "readwrite":
      return ACCESS_LEVEL_CURRENT_READ | ACCESS_LEVEL_CURRENT_WRITE;
    case "write":
      return ACCESS_LEVEL_CURRENT_WRITE;
    default: {
      const _exhaustive: never = access;
      throw new MiravoError(
        `Unhandled access level: ${_exhaustive}`,
        "Use a supported MemberAccess value (read, readwrite, write).",
      );
    }
  }
}

export {
  accessToAccessLevel,
  dataTypeToOPCUA,
  inferValueVariant,
  memberValueToVariant,
  unitToEUInformation,
};
