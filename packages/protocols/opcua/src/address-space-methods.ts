import type { MemberScalar, MethodArgument } from "@miravo/shared";
import type { CallMethodResultOptions } from "node-opcua-types";
import { DataType, type Variant, VariantArrayType, type VariantLike } from "node-opcua-variant";
import { dataTypeToOPCUA } from "./type-mapper.ts";

interface OPCUAMethodInvocationResult {
  readonly success: boolean;
  readonly outputs: Readonly<Record<string, MemberScalar>>;
  readonly error?: string | undefined;
}

interface OPCUAMethodInvoker {
  invokeMethod(
    assetId: string,
    methodName: string,
    argumentsMap?: Readonly<Record<string, MemberScalar>>,
  ): OPCUAMethodInvocationResult | Promise<OPCUAMethodInvocationResult>;
}

type MethodCallback = (error: Error | null, result?: CallMethodResultOptions) => void;

function initialValue(dataType: DataType): number | string | boolean {
  if (dataType === DataType.String) return "";
  if (dataType === DataType.Boolean) return false;
  return 0;
}

function toArgumentOptions(argumentsMap: ReadonlyMap<string, MethodArgument>) {
  return [...argumentsMap].map(([name, argument]) => ({
    name,
    dataType: dataTypeToOPCUA(argument.data_type),
    ...(argument.description ? { description: { text: argument.description } } : {}),
  }));
}

function decodeInputArguments(
  argumentsMap: ReadonlyMap<string, MethodArgument>,
  inputArguments: readonly Variant[],
): Record<string, MemberScalar> {
  const decoded: Record<string, MemberScalar> = {};
  const entries = [...argumentsMap.entries()];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const variant = inputArguments[index];
    if (!entry || !variant) {
      continue;
    }
    decoded[entry[0]] = variant.value as MemberScalar;
  }
  return decoded;
}

function toOutputVariants(
  argumentsMap: ReadonlyMap<string, MethodArgument>,
  outputs: Readonly<Record<string, MemberScalar>>,
): VariantLike[] {
  return [...argumentsMap].map(([name, argument]) => ({
    dataType: dataTypeToOPCUA(argument.data_type),
    arrayType: VariantArrayType.Scalar,
    value:
      outputs[name] ??
      (argument.data_type === "Boolean"
        ? false
        : argument.data_type === "String"
          ? (argument.enum_values?.[0] ?? "")
          : 0),
  }));
}

export type { MethodCallback, OPCUAMethodInvoker };
export { decodeInputArguments, initialValue, toArgumentOptions, toOutputVariants };
