import {
  type ExpressionNode,
  ExpressionSyntaxError,
  evaluateExpression,
  ParameterReferenceError,
  parseExpression,
} from "@miravo/shared";

const parsedCoefficients = new Map<string, ExpressionNode>();

function parseCoefficient(
  value: string,
  parameters: Readonly<Record<string, number>>,
  modelName: string,
): ExpressionNode {
  const cached = parsedCoefficients.get(value);
  if (cached) return cached;
  let ast: ExpressionNode;
  try {
    ast = parseExpression(value);
  } catch (error) {
    if (error instanceof ExpressionSyntaxError) {
      throw new ParameterReferenceError(value, modelName, Object.keys(parameters));
    }
    throw error;
  }
  parsedCoefficients.set(value, ast);
  return ast;
}

/**
 * Resolve a parameter reference or return a literal number.
 * Strings are expressions over numeric literals and "$param.X" references
 * (+ - * /, parentheses, min, max, clamp), e.g. "$param.X" or "$param.X / $param.Y + 2".
 *
 * @param value - A literal number or a "$param" expression string.
 * @param parameters - The asset's resolved parameter values.
 * @param modelName - Used for error messages.
 * @throws ParameterReferenceError if the expression is malformed, uses a non-$param reference, or names a missing parameter.
 * @throws Error if the expression evaluates to a non-finite number (e.g. division by zero).
 */
function resolveParamRef(
  value: number | string,
  parameters: Readonly<Record<string, number>>,
  modelName: string,
): number {
  if (typeof value === "number") {
    return value;
  }

  const ast = parseCoefficient(value, parameters, modelName);
  const unsupported = (): never => {
    throw new ParameterReferenceError(value, modelName, Object.keys(parameters));
  };
  const result = evaluateExpression(ast, {
    param(name) {
      const resolved = Object.hasOwn(parameters, name) ? parameters[name] : undefined;
      return resolved === undefined ? unsupported() : resolved;
    },
    member: unsupported,
    previous: unsupported,
    port: unsupported,
  });

  if (!Number.isFinite(result)) {
    throw new Error(
      `Non-finite coefficient '${value}' in '${modelName}'. Set finite operands and a nonzero denominator.`,
    );
  }
  return result;
}

export { resolveParamRef };
