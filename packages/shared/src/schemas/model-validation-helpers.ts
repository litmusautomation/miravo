import { z } from "zod";
import {
  collectExpressionRefs,
  type ExpressionRefs,
  ExpressionSyntaxError,
  parseExpression,
} from "../expression.ts";
import type { MemberDataTypeSchema } from "./binding-schemas.ts";
import { collectInputRefsGeneric, forEachWeightedSumTerm, isRecord } from "./validation-utils.ts";

export interface MemberRef {
  readonly member: string;
  readonly path: readonly (string | number)[];
  readonly previousTick: boolean;
}

export interface ParamRefInfo {
  readonly param: string;
  readonly path: readonly (string | number)[];
}

export interface PortRefInfo {
  readonly port: string;
  readonly path: readonly (string | number)[];
}

export function isNumericDataType(dataType: z.infer<typeof MemberDataTypeSchema>): boolean {
  return (
    dataType === "Double" ||
    dataType === "Float" ||
    dataType === "Int32" ||
    dataType === "UInt16" ||
    dataType === "UInt32"
  );
}

export function isIntegerCompatibleDataType(
  dataType: z.infer<typeof MemberDataTypeSchema>,
): boolean {
  return dataType === "Int32" || dataType === "UInt16" || dataType === "UInt32";
}

export function isScalarCompatibleWithDataType(
  value: number | string | boolean,
  dataType: z.infer<typeof MemberDataTypeSchema>,
): boolean {
  switch (dataType) {
    case "Boolean":
      return typeof value === "boolean";
    case "String":
      return typeof value === "string";
    case "Double":
    case "Float":
      return typeof value === "number" && Number.isFinite(value);
    case "Int32":
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= -2147483648 &&
        value <= 2147483647
      );
    case "UInt16":
      return (
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 65535
      );
    case "UInt32":
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        value <= 4294967295
      );
    default: {
      const _exhaustive: never = dataType;
      void _exhaustive;
      return false;
    }
  }
}

export function validateMemberMetadata(
  member: {
    readonly data_type: z.infer<typeof MemberDataTypeSchema>;
    readonly unit?: string | undefined;
    readonly enum_values?: readonly string[] | undefined;
  },
  ctx: z.RefinementCtx,
  basePath: readonly (string | number)[],
): void {
  if (
    member.unit !== undefined &&
    (member.data_type === "Boolean" || member.data_type === "String")
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...basePath, "unit"],
      message: `Members with data_type "${member.data_type}" must not declare engineering units. Fix: remove the unit or use a numeric data_type.`,
    });
  }

  if (member.enum_values && member.data_type !== "String") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...basePath, "enum_values"],
      message: `enum_values is only valid for String members. Fix: remove enum_values or change data_type to "String".`,
    });
  }
}

/**
 * Recursively collects all member references (input.member and correlated source)
 * and parameter references ($param.X) from a generator config.
 */
export function collectGeneratorRefs(
  generator: unknown,
  path: readonly (string | number)[],
  memberRefs: MemberRef[],
  paramRefs: ParamRefInfo[],
  portRefs: PortRefInfo[],
): void {
  if (!isRecord(generator)) return;
  if (typeof generator["type"] !== "string") return;

  switch (generator["type"]) {
    case "correlated": {
      if (typeof generator["source"] === "string") {
        memberRefs.push({
          member: generator["source"],
          path: [...path, "source"],
          previousTick: false,
        });
      }
      collectParamRefField(generator["factor"], [...path, "factor"], paramRefs);
      collectParamRefField(generator["offset"], [...path, "offset"], paramRefs);
      return;
    }
    case "sine":
    case "noise":
    case "waveform":
    case "chirp":
      collectParamRefField(generator["center"], [...path, "center"], paramRefs);
      return;
    case "mean-reverting-noise":
      collectParamRefField(generator["mean"], [...path, "mean"], paramRefs);
      return;
    case "second-order":
      collectParamRefField(generator["initial_value"], [...path, "initial_value"], paramRefs);
      collectParamRefField(generator["min"], [...path, "min"], paramRefs);
      collectParamRefField(generator["max"], [...path, "max"], paramRefs);
      collectParamRefField(generator["gain"], [...path, "gain"], paramRefs);
      collectParamRefField(generator["bias"], [...path, "bias"], paramRefs);
      collectInputRefs(generator["input"], [...path, "input"], memberRefs, paramRefs, portRefs);
      return;
    case "first-order-lag":
      collectParamRefField(generator["initial_value"], [...path, "initial_value"], paramRefs);
      collectParamRefField(generator["gain"], [...path, "gain"], paramRefs);
      collectParamRefField(generator["bias"], [...path, "bias"], paramRefs);
      collectInputRefs(generator["input"], [...path, "input"], memberRefs, paramRefs, portRefs);
      return;
    case "transport-delay":
      collectParamRefField(generator["delay"], [...path, "delay"], paramRefs);
      collectInputRefs(generator["input"], [...path, "input"], memberRefs, paramRefs, portRefs);
      return;
    case "integrator":
      collectParamRefField(generator["initial_value"], [...path, "initial_value"], paramRefs);
      collectParamRefField(generator["gain"], [...path, "gain"], paramRefs);
      collectInputRefs(generator["input"], [...path, "input"], memberRefs, paramRefs, portRefs);
      return;
    case "slew-rate-limiter":
      collectParamRefField(generator["initial_value"], [...path, "initial_value"], paramRefs);
      collectInputRefs(generator["input"], [...path, "input"], memberRefs, paramRefs, portRefs);
      return;
    case "hysteresis-relay":
      collectParamRefField(generator["on_threshold"], [...path, "on_threshold"], paramRefs);
      collectParamRefField(generator["off_threshold"], [...path, "off_threshold"], paramRefs);
      collectInputRefs(generator["input"], [...path, "input"], memberRefs, paramRefs, portRefs);
      return;
    case "weighted-sum": {
      collectParamRefField(generator["bias"], [...path, "bias"], paramRefs);
      collectParamRefField(generator["min"], [...path, "min"], paramRefs);
      collectParamRefField(generator["max"], [...path, "max"], paramRefs);
      forEachWeightedSumTerm(generator, path, (term, termPath) => {
        collectParamRefField(term["weight"], [...termPath, "weight"], paramRefs);
        collectInputRefs(term["input"], [...termPath, "input"], memberRefs, paramRefs, portRefs);
      });
      return;
    }
    case "expression": {
      collectParamRefField(generator["min"], [...path, "min"], paramRefs);
      collectParamRefField(generator["max"], [...path, "max"], paramRefs);
      const refs =
        typeof generator["expression"] === "string"
          ? tryCollectExpressionRefs(generator["expression"])
          : undefined;
      if (!refs) return;
      const expressionPath = [...path, "expression"];
      for (const member of refs.members) {
        memberRefs.push({ member, path: expressionPath, previousTick: false });
      }
      for (const member of refs.previousMembers) {
        memberRefs.push({ member, path: expressionPath, previousTick: true });
      }
      for (const param of refs.params) paramRefs.push({ param, path: expressionPath });
      for (const port of refs.ports) portRefs.push({ port, path: expressionPath });
      return;
    }
    case "gate":
      memberRefs.push({
        member: String(generator["enabled_member"]),
        path: [...path, "enabled_member"],
        previousTick: false,
      });
      collectInputRefs(generator["input"], [...path, "input"], memberRefs, paramRefs, portRefs);
      return;
    case "health-dependent": {
      const stages = generator["stages"];
      if (!isRecord(stages)) return;
      for (const [stageName, stageGenerator] of Object.entries(stages)) {
        collectGeneratorRefs(
          stageGenerator,
          [...path, "stages", stageName],
          memberRefs,
          paramRefs,
          portRefs,
        );
      }
      return;
    }
    default:
      return;
  }
}

function collectInputRefs(
  input: unknown,
  path: readonly (string | number)[],
  memberRefs: MemberRef[],
  paramRefs: ParamRefInfo[],
  portRefs: PortRefInfo[],
): void {
  collectInputRefsGeneric(
    input,
    path,
    (member, p) => memberRefs.push({ member, path: p, previousTick: false }),
    (member, p) => memberRefs.push({ member, path: p, previousTick: true }),
    (param, p) => paramRefs.push({ param, path: p }),
    (port, p) => portRefs.push({ port, path: p }),
    (generator, p) => collectGeneratorRefs(generator, p, memberRefs, paramRefs, portRefs),
  );
}

function collectParamRefField(
  value: unknown,
  path: readonly (string | number)[],
  paramRefs: ParamRefInfo[],
): void {
  if (typeof value !== "string") return;
  const refs = tryCollectExpressionRefs(value);
  if (!refs) return;
  for (const param of refs.params) {
    paramRefs.push({ param, path });
  }
}

function tryCollectExpressionRefs(source: string): ExpressionRefs | undefined {
  try {
    return collectExpressionRefs(parseExpression(source));
  } catch (error) {
    if (error instanceof ExpressionSyntaxError) return undefined;
    throw error;
  }
}

export function collectBindingRefs(
  binding: unknown,
  path: readonly (string | number)[],
  memberRefs: MemberRef[],
): void {
  if (!isRecord(binding)) return;
  const type = binding["type"];
  if (type === "threshold" || type === "availability-state") {
    if (typeof binding["member"] === "string") {
      memberRefs.push({
        member: binding["member"],
        path: [...path, "member"],
        previousTick: false,
      });
    }
  }
}

/**
 * Validates integrator wrap_at constraint: when wrap is true, wrap_at must be
 * a finite positive number. Recurses into nested generators (health-dependent stages,
 * inline sub-generators).
 */
export function validateIntegratorWrapAt(
  generator: unknown,
  path: readonly (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (!isRecord(generator)) return;
  const type = generator["type"];
  if (typeof type !== "string") return;

  if (type === "integrator") {
    if (
      generator["wrap"] === true &&
      (typeof generator["wrap_at"] !== "number" ||
        !Number.isFinite(generator["wrap_at"]) ||
        generator["wrap_at"] <= 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...path, "wrap_at"],
        message:
          "wrap_at must be a finite number greater than 0 when wrap is true. Fix: Set wrap_at to a positive number, or set wrap to false.",
      });
    }
  }

  if (type === "health-dependent") {
    const stages = generator["stages"];
    if (isRecord(stages)) {
      for (const [stageName, stageGen] of Object.entries(stages)) {
        validateIntegratorWrapAt(stageGen, [...path, "stages", stageName], ctx);
      }
    }
  }

  function recurseInputGenerator(input: unknown, basePath: readonly (string | number)[]): void {
    if (!isRecord(input) || !("generator" in input)) return;
    validateIntegratorWrapAt(input["generator"], [...basePath, "generator"], ctx);
  }

  recurseInputGenerator(generator["input"], [...path, "input"]);

  forEachWeightedSumTerm(generator, path, (term, termPath) => {
    recurseInputGenerator(term["input"], [...termPath, "input"]);
  });
}

export function exampleValueForDataType(
  dataType: z.infer<typeof MemberDataTypeSchema>,
): number | string | boolean {
  switch (dataType) {
    case "Boolean":
      return false;
    case "String":
      return "";
    case "Double":
    case "Float":
    case "Int32":
    case "UInt16":
    case "UInt32":
      return 0;
    default: {
      const _exhaustive: never = dataType;
      void _exhaustive;
      return 0;
    }
  }
}
