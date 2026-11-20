import type { MemberScalar, MemberValue } from "@miravo/shared";

/** Typed intermediate for a single parsed fault trigger clause (e.g., "flow_rate < 30"). */
export interface ParsedConditionClause {
  readonly memberName: string;
  readonly operator: "<" | ">";
  readonly threshold: number;
}

export type ParsedCondition = readonly ParsedConditionClause[];

const CONDITION_CLAUSE_REGEX = /^(\S+)\s*([<>])\s*(\S+)$/;
const CONDITION_AND_SPLIT_REGEX = /\s+AND\s+/i;

/**
 * Parse a fault trigger condition string into a typed structure.
 * Supports one or more threshold comparisons joined by AND:
 * "member_name < value" or "speed > 500 AND pressure < 2.5".
 *
 * @returns ParsedConditionClause[] if the string is valid, undefined otherwise.
 */
export function parseCondition(condition: string): ParsedConditionClause[] | undefined {
  const clauses = condition
    .split(CONDITION_AND_SPLIT_REGEX)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);

  if (clauses.length === 0) return undefined;

  const parsedClauses: ParsedConditionClause[] = [];

  for (const clause of clauses) {
    const match = CONDITION_CLAUSE_REGEX.exec(clause);
    if (!match) return undefined;

    const memberName = match[1];
    const operator = match[2];
    const thresholdStr = match[3];
    if (!memberName || !operator || !thresholdStr) return undefined;

    const threshold = Number(thresholdStr);
    if (Number.isNaN(threshold)) return undefined;
    if (operator !== "<" && operator !== ">") return undefined;

    parsedClauses.push({ memberName, operator, threshold });
  }

  return parsedClauses;
}

/**
 * Evaluate a condition against process values (before observation effects).
 * Falls back to observed members if the process value is not available.
 */
export function evaluateConditionFromProcessValues(
  condition: string,
  processValues: ReadonlyMap<string, MemberScalar>,
  members: ReadonlyMap<string, MemberValue>,
): boolean {
  const parsedClauses = parseCondition(condition);
  if (!parsedClauses) return false;

  return parsedClauses.every((clause) => {
    const processVal = processValues.get(clause.memberName);
    if (processVal !== undefined && typeof processVal === "number") {
      if (clause.operator === "<") return processVal < clause.threshold;
      return processVal > clause.threshold;
    }

    const member = members.get(clause.memberName);
    if (!member || typeof member.value !== "number") return false;
    if (clause.operator === "<") return member.value < clause.threshold;
    return member.value > clause.threshold;
  });
}
