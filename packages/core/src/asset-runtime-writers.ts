import type { MemberScalar, MemberWriteFailureReason, ParameterDefinition } from "@miravo/shared";
import { isScalarCompatibleWithDataType, MiravoError } from "@miravo/shared";
import type { AssetNode } from "./asset-graph.ts";
import type { CompiledMember, CompiledModel } from "./model-compiler.ts";
import { isBoundRangePhrase, numericOverrideError } from "./parameter-validation.ts";

interface ParameterWriteValidationResult {
  readonly success: boolean;
  readonly asset?: AssetNode;
  readonly reason?: MemberWriteFailureReason;
  readonly normalizedValue?: number;
  readonly error?: MiravoError;
  readonly context?: string;
}

interface MemberWriteValidationResult {
  readonly success: boolean;
  readonly reason?: MemberWriteFailureReason;
  readonly asset?: AssetNode;
  readonly normalizedValue?: MemberScalar;
  readonly error?: MiravoError;
  readonly context?: string;
}

const isCompatibleMemberValue = isScalarCompatibleWithDataType;

export function activeReadOnlyGuard(asset: AssetNode, member: CompiledMember | undefined) {
  const guard = member?.readOnlyWhen;
  return guard && asset.parameters[guard.parameter] === guard.equals ? guard : undefined;
}

function isNumericParameterDefinition(
  parameter: ParameterDefinition | undefined,
): parameter is Extract<ParameterDefinition, { type: "float" | "int" }> {
  return parameter?.type === "float" || parameter?.type === "int";
}

function getSettableParameterNames(model: CompiledModel | undefined): string[] {
  return Object.entries(model?.parameters ?? {})
    .filter(([, parameter]) => isNumericParameterDefinition(parameter))
    .map(([name]) => name);
}

/**
 * Encapsulates all parameter-write and member-write logic for TwinRuntime.
 * Receives read-only access to assets and model definitions via getter callbacks,
 * and a direct reference to the member-overrides map for mutation.
 */
export class AssetRuntimeWriters {
  constructor(
    private readonly getAssets: () => ReadonlyMap<string, AssetNode>,
    private readonly getModels: () => ReadonlyMap<string, CompiledModel>,
    private readonly memberOverrides: Map<string, Map<string, MemberScalar>>,
  ) {}

  validateParameterWrite(
    assetId: string,
    param: string,
    value: number,
  ): ParameterWriteValidationResult {
    const asset = this.getAssets().get(assetId);
    if (!asset) {
      return {
        success: false,
        error: new MiravoError(
          `setParameter("${assetId}", "${param}"): asset not found.`,
          "Check the asset ID. Run 'miravo status' to list active assets.",
        ),
        reason: "not-found",
        context: `setParameter asset="${assetId}"`,
      };
    }

    const model = this.getModels().get(asset.assetType);
    const parameterDef = model?.parameters?.[param];
    if (!parameterDef) {
      const valid = getSettableParameterNames(model);
      return {
        success: false,
        error: new MiravoError(
          `setParameter("${assetId}", "${param}"): parameter not defined in model "${asset.assetType}".`,
          `Valid numeric parameters: ${valid.length > 0 ? valid.map((k) => `"${k}"`).join(", ") : "(none)"}. Add a numeric parameter to the model or correct the spelling.`,
        ),
        reason: "not-found",
        context: `setParameter asset="${assetId}"`,
      };
    }

    if (!isNumericParameterDefinition(parameterDef)) {
      const valid = getSettableParameterNames(model);
      return {
        success: false,
        error: new MiravoError(
          `setParameter("${assetId}", "${param}"): parameter "${param}" is type "${parameterDef.type}", but setParameter only supports numeric parameters.`,
          `Use numeric parameters (float/int). Valid numeric parameters: ${valid.length > 0 ? valid.map((k) => `"${k}"`).join(", ") : "(none)"}.`,
        ),
        reason: "not-writable",
        context: `setParameter asset="${assetId}"`,
      };
    }

    const allowed = numericOverrideError(parameterDef, value);
    if (allowed) {
      return {
        success: false,
        reason: isBoundRangePhrase(allowed) ? "out-of-range" : "type-mismatch",
        error: new MiravoError(
          `setParameter("${assetId}", "${param}", ${value}): invalid value; expected ${allowed}.`,
          parameterDef.type === "int" && !Number.isSafeInteger(value) && Number.isFinite(value)
            ? "Integer parameters require safe whole numbers. Pass a safe integer value."
            : `Set "${param}" ${isBoundRangePhrase(allowed) ? allowed : `to ${allowed}`}.`,
        ),
      };
    }

    return {
      success: true,
      asset: asset,
      normalizedValue: parameterDef.type === "int" ? Math.trunc(value) : value,
    };
  }

  applyParameterWrites(
    asset: AssetNode,
    writes: readonly Readonly<{ parameter: string; value: number }>[],
  ): void {
    if (writes.length === 0) {
      return;
    }

    const nextParameters = { ...asset.parameters };
    for (const write of writes) {
      nextParameters[write.parameter] = write.value;
    }
    asset.parameters = nextParameters;
  }

  validateMemberWrite(
    assetId: string,
    memberName: string,
    value: MemberScalar,
  ): MemberWriteValidationResult {
    const asset = this.getAssets().get(assetId);
    if (!asset) {
      return {
        success: false,
        reason: "not-found",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): asset not found.`,
          "Check the asset ID. Run 'miravo status' to list active assets.",
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    const model = this.getModels().get(asset.assetType);
    const member = model?.membersByName.get(memberName);
    if (!member) {
      return {
        success: false,
        reason: "not-found",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): member not defined in model "${asset.assetType}".`,
          "Target a declared writable variable member.",
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    if (member.kind !== "variable") {
      return {
        success: false,
        reason: "not-writable",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): "${memberName}" is a property.`,
          "Only variable members can be written at runtime.",
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    if (member.access !== "readwrite" && member.access !== "write") {
      return {
        success: false,
        reason: "not-writable",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): "${memberName}" is not writable.`,
          'Set the member access to "readwrite" or "write" to allow runtime writes.',
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    const guard = activeReadOnlyGuard(asset, member);
    if (guard) {
      return {
        success: false,
        reason: "not-writable",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): read-only while ${guard.parameter}=${guard.equals}.`,
          guard.fix,
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    if (member.binding) {
      return {
        success: false,
        reason: "not-writable",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): "${memberName}" is runtime-bound.`,
          "Write to a command or setpoint member without a binding.",
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    if (!isCompatibleMemberValue(value, member.dataType)) {
      return {
        success: false,
        reason: "type-mismatch",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): value "${String(value)}" is incompatible with data_type "${member.dataType}".`,
          "Pass a value that matches the member data_type.",
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    if (member.enumValues && typeof value === "string" && !member.enumValues.includes(value)) {
      return {
        success: false,
        reason: "type-mismatch",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): value "${value}" is not allowed.`,
          `Use one of: ${member.enumValues.join(", ")}.`,
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    if (
      typeof value === "number" &&
      member.euRange &&
      (value < member.euRange[0] || value > member.euRange[1])
    ) {
      const [min, max] = member.euRange;
      return {
        success: false,
        reason: "out-of-range",
        error: new MiravoError(
          `setMemberValue("${assetId}", "${memberName}"): value ${value} is outside eu_range [${min}, ${max}].`,
          `Write a value between ${min} and ${max}.`,
        ),
        context: `setMemberValue asset="${assetId}"`,
      };
    }

    return {
      success: true,
      asset: asset,
      normalizedValue: value,
    };
  }

  applyMemberWrite(asset: AssetNode, memberName: string, value: MemberScalar): void {
    const overrides = this.memberOverrides.get(asset.id) ?? new Map<string, MemberScalar>();
    overrides.set(memberName, value);
    this.memberOverrides.set(asset.id, overrides);

    const previous = asset.members.get(memberName);
    asset.members.set(memberName, {
      value,
      timestamp: previous?.timestamp ?? 0,
      quality: "good",
    });
  }

  getMemberOverridesSnapshot(assetId: string): ReadonlyMap<string, MemberScalar> {
    const overrides = this.memberOverrides.get(assetId);
    if (!overrides || overrides.size === 0) return EMPTY_OVERRIDES;
    return new Map(overrides);
  }
}

const EMPTY_OVERRIDES: ReadonlyMap<string, MemberScalar> = new Map();
