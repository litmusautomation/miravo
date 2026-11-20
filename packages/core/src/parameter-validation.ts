import type { ParameterDefinition } from "@miravo/shared";

/** True for range phrases ("between …", "at least …", "at most …") that read as `Set "x" <phrase>`. */
export function isBoundRangePhrase(phrase: string): boolean {
  return (
    phrase.startsWith("between ") || phrase.startsWith("at least ") || phrase.startsWith("at most ")
  );
}

/** The same numeric override contract applies at load time and during runtime writes. */
export function numericOverrideError(
  parameter: ParameterDefinition | undefined,
  value: number,
): string | undefined {
  if (!parameter) return "a defined numeric parameter";
  if (parameter.type !== "float" && parameter.type !== "int")
    return "a numeric parameter (float or int)";
  if (!Number.isFinite(value)) return "a finite number";
  if (parameter.type === "int" && !Number.isSafeInteger(value)) return "a safe integer";
  if (parameter.min !== undefined && value < parameter.min) {
    return parameter.max !== undefined
      ? `between ${parameter.min} and ${parameter.max}`
      : `at least ${parameter.min}`;
  }
  if (parameter.max !== undefined && value > parameter.max) {
    return parameter.min !== undefined
      ? `between ${parameter.min} and ${parameter.max}`
      : `at most ${parameter.max}`;
  }
  return undefined;
}
