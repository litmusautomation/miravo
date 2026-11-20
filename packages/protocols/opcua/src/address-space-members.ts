import type {
  MemberDataType,
  MemberDefinition,
  MemberScalar,
  MemberWriteFailureReason,
  MemberWriteResult,
} from "@miravo/shared";
import type { INamespace, ISessionContext, Namespace, UAVariable } from "node-opcua-address-space";
import type { StatusCode } from "node-opcua-status-code";
import { StatusCodes } from "node-opcua-status-code";
import { DataType, Variant, VariantArrayType } from "node-opcua-variant";
import { accessToAccessLevel, unitToEUInformation } from "./type-mapper.ts";

/** Engine write hook: forwards an OPC UA client write to the engine and reports why it was rejected. */
export interface OPCUAMemberWriter {
  writeMember(assetId: string, memberName: string, value: MemberScalar): MemberWriteResult;
}

function writeFailureToStatusCode(reason: MemberWriteFailureReason): StatusCode {
  switch (reason) {
    case "not-found":
      return StatusCodes.BadNodeIdUnknown;
    case "not-writable":
      return StatusCodes.BadNotWritable;
    case "type-mismatch":
      return StatusCodes.BadTypeMismatch;
    case "out-of-range":
      return StatusCodes.BadOutOfRange;
    default: {
      const _: never = reason;
      void _;
      return StatusCodes.BadInternalError;
    }
  }
}

const NUMERIC_DATA_TYPES: ReadonlySet<MemberDataType> = new Set([
  "Double",
  "Float",
  "Int32",
  "UInt16",
  "UInt32",
]);

type WriteValueCallback = (error: Error | null, statusCode?: StatusCode) => void;
type WriteValueFn = (
  context: ISessionContext,
  dataValue: { readonly value: Variant },
  indexRange: unknown,
  callback: WriteValueCallback,
) => void;

/**
 * Creates the member variable. Numeric members with an `eu_range` become AnalogItemType nodes
 * (mandatory EURange, optional EngineeringUnits). Numeric members with only a `unit` stay plain
 * variables with an EngineeringUnits property, since AnalogItemType requires an EURange.
 */
function createMemberVariable(
  namespace: Namespace,
  options: Parameters<INamespace["addVariable"]>[0],
  def: MemberDefinition,
): UAVariable {
  const numeric = NUMERIC_DATA_TYPES.has(def.dataType);
  const engineeringUnits = numeric ? unitToEUInformation(def.unit) : undefined;

  if (numeric && def.euRange) {
    return namespace.addAnalogDataItem({
      ...options,
      engineeringUnitsRange: { low: def.euRange[0], high: def.euRange[1] },
      ...(engineeringUnits ? { engineeringUnits } : {}),
    });
  }

  const variable = namespace.addVariable(options);
  if (engineeringUnits) {
    namespace.addVariable({
      propertyOf: variable,
      browseName: { name: "EngineeringUnits", namespaceIndex: 0 },
      dataType: "EUInformation",
      accessLevel: accessToAccessLevel("read"),
      minimumSamplingInterval: 0,
      value: new Variant({ dataType: DataType.ExtensionObject, value: engineeringUnits }),
    });
  }
  return variable;
}

/**
 * Routes OPC UA client writes through the engine before node-opcua stores them, so the engine stays the
 * single source of truth (admin API, MQTT and Modbus see the same value) and can reject bad values.
 * Wraps `writeValue` because node-opcua's setter binding still stores a value whose write returned Bad.
 * Runs after a strict data-type check so the engine is never updated for a write node-opcua would refuse.
 */
function guardClientWrites(
  variable: UAVariable,
  writer: OPCUAMemberWriter | undefined,
  assetId: string,
  memberName: string,
  dataType: DataType,
): void {
  const original = variable.writeValue.bind(variable) as unknown as WriteValueFn;
  const guarded: WriteValueFn = (context, dataValue, indexRange, callback) => {
    const variant = dataValue.value;
    if (variant.arrayType !== VariantArrayType.Scalar || variant.dataType !== dataType) {
      callback(null, StatusCodes.BadTypeMismatch);
      return;
    }
    if (!writer) {
      callback(null, StatusCodes.BadNotWritable);
      return;
    }
    const result = writer.writeMember(assetId, memberName, variant.value as MemberScalar);
    if (!result.success) {
      callback(null, writeFailureToStatusCode(result.reason));
      return;
    }
    original(context, dataValue, indexRange, callback);
  };
  (variable as unknown as { writeValue: WriteValueFn }).writeValue = (
    context,
    dataValue,
    indexRange,
    callback,
  ) =>
    typeof indexRange === "function"
      ? guarded(context, dataValue, null, indexRange as WriteValueCallback)
      : guarded(context, dataValue, indexRange, callback);
}

export { createMemberVariable, guardClientWrites };
