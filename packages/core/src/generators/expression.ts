import {
  type ExpressionGenerator,
  type ExpressionNode,
  type ExpressionResolver,
  ExpressionSyntaxError,
  evaluateExpression,
  type Generator,
  GeneratorConfigError,
  type GeneratorContext,
  parseExpression,
} from "@miravo/shared";
import { clampValue } from "./generator-utils.ts";
import { resolveParamRef } from "./param-ref.ts";

function createExpressionGenerator(
  config: ExpressionGenerator,
  modelName = "",
  memberName = "",
): Generator {
  let ast: ExpressionNode;
  try {
    ast = parseExpression(config.expression);
  } catch (error) {
    if (error instanceof ExpressionSyntaxError) {
      throw new GeneratorConfigError(memberName, modelName, error.message, error.fix);
    }
    throw error;
  }

  const fail = (message: string, fix: string): never => {
    throw new GeneratorConfigError(memberName, modelName, message, fix);
  };

  const toNumber = (value: unknown, label: string): number => {
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    return fail(
      `Expression reference ${label} resolved to non-numeric value "${String(value)}".`,
      "Reference numeric or Boolean members, parameters and ports only.",
    );
  };

  return {
    type: "expression",
    generate(context: GeneratorContext): number {
      const resolver: ExpressionResolver = {
        member(name) {
          const value = context.memberValues.get(name);
          if (value === undefined) {
            return fail(
              `Expression member "${name}" not found in memberValues.`,
              `Ensure member "${name}" is defined earlier in the model's members map so it is evaluated before this generator, or use $prev.${name} for the previous tick.`,
            );
          }
          return toNumber(value, `"${name}"`);
        },
        previous(name) {
          const value = context.previousProcessValues.get(name);
          if (value === undefined) {
            return fail(
              `Expression previous-tick member "$prev.${name}" not found in previousProcessValues.`,
              `Ensure member "${name}" exists and has an initial/default value before using $prev.${name}.`,
            );
          }
          return toNumber(value, `"$prev.${name}"`);
        },
        param(name) {
          const value = Object.hasOwn(context.parameters, name)
            ? context.parameters[name]
            : undefined;
          if (value === undefined) {
            return fail(
              `Expression parameter "$param.${name}" not found.`,
              `Define "${name}" under the model's parameters section as a float or int.`,
            );
          }
          return toNumber(value, `"$param.${name}"`);
        },
        port(name) {
          const value = context.inputPorts.get(name);
          if (value === undefined) {
            return fail(
              `Expression port "$port.${name}" not found.`,
              `Declare "${name}" under the model's inputs section.`,
            );
          }
          return toNumber(value, `"$port.${name}"`);
        },
      };

      const value = evaluateExpression(ast, resolver);
      if (!Number.isFinite(value)) {
        fail(
          `Expression "${config.expression}" evaluated to a non-finite value.`,
          "Guard denominators against zero with max(..., 0.001), sqrt and fractional pow arguments with max(..., 0), and keep operands finite.",
        );
      }

      const min =
        config.min === null ? null : resolveParamRef(config.min, context.parameters, modelName);
      const max =
        config.max === null ? null : resolveParamRef(config.max, context.parameters, modelName);
      return clampValue(value, min, max);
    },
  };
}

export { createExpressionGenerator };
