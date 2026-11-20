import { PARAM_REFERENCE_REGEX } from "../constants.ts";
import { collectExpressionRefs, ExpressionSyntaxError, parseExpression } from "../expression.ts";

/** Type guard for plain objects (non-null, non-array, typeof === "object"). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Extracts the parameter name from a `$param.X` reference string, or undefined if not a match. */
export function extractParameterReferenceName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = PARAM_REFERENCE_REGEX.exec(value);
  return match?.[1];
}

/**
 * Returns an actionable problem description when `value` is not a valid `$param` coefficient
 * expression (numbers, `$param.X`, + - * /, parentheses, min/max/clamp), or undefined when it is.
 */
export function paramExpressionProblem(value: string): string | undefined {
  try {
    const refs = collectExpressionRefs(parseExpression(value));
    const foreign = [
      ...refs.members,
      ...[...refs.previousMembers].map((name) => `$prev.${name}`),
      ...[...refs.ports].map((name) => `$port.${name}`),
    ];
    if (foreign.length > 0) {
      return `"${value}" references ${foreign.join(", ")}, but coefficient fields are evaluated once per asset and may only use numbers and $param.X. Fix: use the "expression" generator for member, $prev or $port references, or replace them with $param.X.`;
    }
    return undefined;
  } catch (error) {
    if (error instanceof ExpressionSyntaxError) {
      return `${error.message} Fix: ${error.fix}`;
    }
    throw error;
  }
}

/** Iterates weighted-sum terms; no-op if generator is not a weighted-sum. Shared to avoid clone between model-schema and asset-model. */
export function forEachWeightedSumTerm(
  generator: unknown,
  path: readonly (string | number)[],
  fn: (term: Record<string, unknown>, termPath: readonly (string | number)[]) => void,
): void {
  if (!isRecord(generator) || generator["type"] !== "weighted-sum") return;
  const terms = generator["terms"];
  if (!Array.isArray(terms)) return;
  for (let i = 0; i < terms.length; i++) {
    const term = terms[i];
    if (!isRecord(term)) continue;
    fn(term, [...path, "terms", i]);
  }
}

interface InputRefCallbacks {
  onMember?(member: string, path: readonly (string | number)[]): void;
  onPreviousMember?(member: string, path: readonly (string | number)[]): void;
  onParam?(param: string, path: readonly (string | number)[]): void;
  onPort?(port: string, path: readonly (string | number)[]): void;
  onGenerator?(generator: unknown, path: readonly (string | number)[]): void;
}

function forEachInputRef(
  input: unknown,
  path: readonly (string | number)[],
  cb: InputRefCallbacks,
): void {
  if (!isRecord(input)) return;
  const memberPath = [...path, "member"];
  const previousMemberPath = [...path, "previous_member"];
  const paramPath = [...path, "param"];
  const portPath = [...path, "port"];
  const generatorPath = [...path, "generator"];
  if (typeof input["member"] === "string") cb.onMember?.(input["member"], memberPath);
  if (typeof input["previous_member"] === "string") {
    cb.onPreviousMember?.(input["previous_member"], previousMemberPath);
  }
  if (typeof input["param"] === "string") cb.onParam?.(input["param"], paramPath);
  if (typeof input["port"] === "string") cb.onPort?.(input["port"], portPath);
  if ("generator" in input) cb.onGenerator?.(input["generator"], generatorPath);
}

function buildInputRefCallbacks(
  onMember: (member: string, path: readonly (string | number)[]) => void,
  onPreviousMember: (member: string, path: readonly (string | number)[]) => void,
  onParam: (param: string, path: readonly (string | number)[]) => void,
  onPort: (port: string, path: readonly (string | number)[]) => void,
  onGenerator: (generator: unknown, path: readonly (string | number)[]) => void,
): InputRefCallbacks {
  return { onMember, onPreviousMember, onParam, onPort, onGenerator };
}

/** Single implementation of input-ref collection to avoid clone between model-schema and asset-model. */
export function collectInputRefsGeneric(
  input: unknown,
  path: readonly (string | number)[],
  pushMember: (member: string, path: readonly (string | number)[]) => void,
  pushPreviousMember: (member: string, path: readonly (string | number)[]) => void,
  pushParam: (param: string, path: readonly (string | number)[]) => void,
  pushPort: (port: string, path: readonly (string | number)[]) => void,
  recurse: (generator: unknown, path: readonly (string | number)[]) => void,
): void {
  forEachInputRef(
    input,
    path,
    buildInputRefCallbacks(pushMember, pushPreviousMember, pushParam, pushPort, recurse),
  );
}
