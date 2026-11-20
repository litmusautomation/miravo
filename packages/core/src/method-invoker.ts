import type { MemberScalar, MethodArgument, MethodDefinition } from "@miravo/shared";
import { isScalarCompatibleWithDataType } from "@miravo/shared";
import type { AssetRuntime } from "./asset-runtime.ts";

export interface MethodInvocationResult {
  readonly success: boolean;
  readonly message: string;
  readonly error?: string | undefined;
  readonly outputs: Readonly<Record<string, MemberScalar>>;
}

const isCompatibleMethodValue = isScalarCompatibleWithDataType;

function defaultValueForMethodArgument(
  argument: MethodArgument,
  name: string,
  success: boolean,
): MemberScalar {
  if (name === "accepted" && argument.data_type === "Boolean") {
    return success;
  }
  switch (argument.data_type) {
    case "Boolean":
      return false;
    case "String":
      return argument.enum_values?.[0] ?? "";
    case "Int32":
    case "UInt16":
    case "UInt32":
    case "Double":
    case "Float":
      return 0;
    default: {
      const _exhaustive: never = argument.data_type;
      return _exhaustive;
    }
  }
}

function buildMethodOutputs(
  definition: MethodDefinition,
  success: boolean,
): Record<string, MemberScalar> {
  const outputs: Record<string, MemberScalar> = {};
  for (const [name, argument] of definition.outputArguments) {
    outputs[name] = defaultValueForMethodArgument(argument, name, success);
  }
  return outputs;
}

export function invokeMethod(
  assetId: string,
  methodName: string,
  argumentsMap: Readonly<Record<string, MemberScalar>> = {},
  runtime: AssetRuntime,
): MethodInvocationResult {
  const asset = runtime.getAsset(assetId);
  if (!asset) {
    return {
      success: false,
      message: `Asset "${assetId}" not found.`,
      error: "Check the asset ID. Run 'miravo status' to list active assets.",
      outputs: {},
    };
  }

  const model = runtime.getModel(asset.assetType);
  const method = model?.methodDefs.get(methodName);
  if (!model || !method) {
    const available = [...(model?.methodDefs.keys() ?? [])];
    return {
      success: false,
      message: `Method "${methodName}" is not defined on model "${asset.assetType}".`,
      error: `Available methods: ${available.length > 0 ? available.join(", ") : "(none)"}.`,
      outputs: {},
    };
  }

  if (!method.runtime) {
    return {
      success: false,
      message: `Method "${methodName}" is descriptive only.`,
      error: "Add a runtime block to the method definition to make it executable.",
      outputs: buildMethodOutputs(method, false),
    };
  }

  const providedArguments = new Set(Object.keys(argumentsMap));
  for (const [argumentName, argumentDef] of method.inputArguments) {
    if (!providedArguments.has(argumentName)) {
      return {
        success: false,
        message: `Method "${methodName}" is missing input argument "${argumentName}".`,
        error: `Provide "${argumentName}" with data_type "${argumentDef.data_type}".`,
        outputs: buildMethodOutputs(method, false),
      };
    }

    const value = argumentsMap[argumentName];
    if (value === undefined || !isCompatibleMethodValue(value, argumentDef.data_type)) {
      return {
        success: false,
        message: `Method "${methodName}" argument "${argumentName}" is invalid.`,
        error: `Pass a value compatible with data_type "${argumentDef.data_type}".`,
        outputs: buildMethodOutputs(method, false),
      };
    }

    if (
      argumentDef.enum_values &&
      typeof value === "string" &&
      !argumentDef.enum_values.includes(value)
    ) {
      return {
        success: false,
        message: `Method "${methodName}" argument "${argumentName}" value "${value}" is not allowed.`,
        error: `Use one of: ${argumentDef.enum_values.join(", ")}.`,
        outputs: buildMethodOutputs(method, false),
      };
    }
  }

  for (const argumentName of providedArguments) {
    if (!method.inputArguments.has(argumentName)) {
      return {
        success: false,
        message: `Method "${methodName}" does not define input argument "${argumentName}".`,
        error: `Valid input arguments: ${[...method.inputArguments.keys()].join(", ") || "(none)"}.`,
        outputs: buildMethodOutputs(method, false),
      };
    }
  }

  switch (method.runtime.type) {
    case "clear-faults":
      runtime.clearAllFaults(assetId);
      return {
        success: true,
        message: `Method "${methodName}" executed on asset "${assetId}".`,
        outputs: buildMethodOutputs(method, true),
      };

    case "reset-lifecycle": {
      const maintained = runtime.maintainAsset(assetId, {
        reason: "manual",
        stage: method.runtime.stage,
        clearFaults: method.runtime.clear_faults,
      });
      if (!maintained) {
        return {
          success: false,
          message: `Method "${methodName}" could not restore the lifecycle of asset "${assetId}".`,
          error:
            "The model must define a lifecycle, and the optional stage must be one of its stages.",
          outputs: buildMethodOutputs(method, false),
        };
      }
      return {
        success: true,
        message: `Method "${methodName}" executed on asset "${assetId}".`,
        outputs: buildMethodOutputs(method, true),
      };
    }

    case "set-parameters": {
      type ResolvedParamWrite = { readonly parameter: string; readonly value: number };
      const resolvedWrites: ResolvedParamWrite[] = [];
      for (const write of method.runtime.writes) {
        const value = "argument" in write ? argumentsMap[write.argument] : write.value;
        if (typeof value !== "number" || !Number.isFinite(value)) {
          return {
            success: false,
            message: `Method "${methodName}" could not resolve numeric parameter write for "${write.parameter}".`,
            error: `Provide a numeric value for "${"argument" in write ? write.argument : write.parameter}".`,
            outputs: buildMethodOutputs(method, false),
          };
        }
        resolvedWrites.push({ parameter: write.parameter, value });
      }
      const applied = runtime.setParametersAtomic(assetId, resolvedWrites);
      if (!applied.success) {
        return {
          success: false,
          message: `Method "${methodName}" failed while writing parameters: ${applied.message}`,
          error: applied.fix,
          outputs: buildMethodOutputs(method, false),
        };
      }
      return {
        success: true,
        message: `Method "${methodName}" executed on asset "${assetId}".`,
        outputs: buildMethodOutputs(method, true),
      };
    }

    case "set-members": {
      type ResolvedMemberWrite = { readonly member: string; readonly value: MemberScalar };
      const resolvedWrites: ResolvedMemberWrite[] = [];
      for (const write of method.runtime.writes) {
        const value = "argument" in write ? argumentsMap[write.argument] : write.value;
        if (value === undefined) {
          return {
            success: false,
            message: `Method "${methodName}" could not resolve runtime write for "${write.member}".`,
            error: `Provide the "${"argument" in write ? write.argument : write.member}" input argument.`,
            outputs: buildMethodOutputs(method, false),
          };
        }
        resolvedWrites.push({ member: write.member, value });
      }
      const applied = runtime.setMembersAtomic(assetId, resolvedWrites);
      if (!applied.success) {
        return {
          success: false,
          message: `Method "${methodName}" failed while writing members: ${applied.message}`,
          error: applied.fix,
          outputs: buildMethodOutputs(method, false),
        };
      }
      return {
        success: true,
        message: `Method "${methodName}" executed on asset "${assetId}".`,
        outputs: buildMethodOutputs(method, true),
      };
    }

    default: {
      const _exhaustive: never = method.runtime;
      return {
        success: false,
        message: `Method "${methodName}" runtime is unsupported.`,
        error: `Unhandled runtime: ${JSON.stringify(_exhaustive)}`,
        outputs: {},
      };
    }
  }
}
