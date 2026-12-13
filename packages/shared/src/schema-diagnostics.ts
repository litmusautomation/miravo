import { z } from "zod";

/** One schema problem with a readable location, a short message and an actionable hint. */
export interface SchemaDiagnostic {
  /** Dotted/indexed path of the offending node, e.g. `areas[0].lines[0].assets[2]`. Empty for the document root. */
  readonly path: string;
  readonly code?: string | undefined;
  readonly category?: "correctness" | "realism" | undefined;
  readonly message: string;
  readonly hint: string;
  /** 1-based source line of the offending node, when the caller can locate it. */
  readonly line?: number | undefined;
}

type PathKey = string | number;
type Locate = (path: readonly PathKey[]) => number | undefined;
interface SchemaDef {
  readonly type?: unknown;
  readonly checks?: unknown;
  readonly innerType?: unknown;
  readonly in?: unknown;
  readonly out?: unknown;
  readonly getter?: unknown;
  readonly options?: unknown;
  readonly shape?: unknown;
  readonly element?: unknown;
  readonly valueType?: unknown;
  readonly items?: unknown;
  readonly entries?: unknown;
  readonly values?: unknown;
}
interface AnySchema {
  readonly def: SchemaDef;
}
interface NumberCheck {
  readonly check?: string;
  readonly value?: number;
  readonly inclusive?: boolean;
  readonly format?: string;
}

const MAX_DID_YOU_MEAN_DISTANCE = 2;

/** Structural subset of a Zod schema used to load and validate config files. */
export interface SafeParseSchema<T> {
  safeParse(
    data: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: z.core.$ZodIssue[] } };
}

function plainPath(path: readonly PropertyKey[]): PathKey[] {
  return path.map((key) => (typeof key === "symbol" ? String(key) : key));
}

/** Render an issue path as `areas[0].lines[1].name`. */
export function formatSchemaPath(path: readonly PathKey[]): string {
  let out = "";
  for (const key of path) {
    if (typeof key === "number") out += `[${key}]`;
    else if (/^[A-Za-z_][\w-]*$/.test(key)) out += out ? `.${key}` : key;
    else out += `[${JSON.stringify(key)}]`;
  }
  return out;
}

/** Closest candidate within a small edit distance, or undefined. */
export function closestMatch(input: string, candidates: readonly string[]): string | undefined {
  const needle = input.toLowerCase();
  const limit = Math.min(MAX_DID_YOU_MEAN_DISTANCE, Math.max(1, Math.floor(needle.length / 3)));
  let best: { name: string; distance: number } | undefined;
  for (const name of candidates) {
    const distance = editDistance(needle, name.toLowerCase());
    if (distance <= limit && (!best || distance < best.distance)) best = { name, distance };
  }
  return best?.name;
}

function editDistance(a: string, b: string): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      if (i === 0) {
        (rows[0] as number[])[j] = j;
        continue;
      }
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const row = rows[i] as number[];
      const prev = rows[i - 1] as number[];
      let best = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, ((rows[i - 2] as number[])[j - 2] ?? 0) + 1);
      }
      row[j] = best;
    }
  }
  return rows[a.length]?.[b.length] ?? 0;
}

/**
 * Turn every issue of a failed parse into one diagnostic. `schema` and `data` give
 * the hints context (allowed keys, ranges); `locate` maps a path to a source line.
 */
export function schemaDiagnostics(
  issues: readonly z.core.$ZodIssue[],
  schema: unknown,
  data: unknown,
  locate?: Locate,
): readonly SchemaDiagnostic[] {
  const out: SchemaDiagnostic[] = [];
  const seen = new Set<string>();
  for (const issue of issues) {
    for (const diagnostic of describeIssue(issue, schema, data, locate)) {
      const key = `${diagnostic.path}\u0000${diagnostic.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(diagnostic);
    }
  }
  return out;
}

function describeIssue(
  issue: z.core.$ZodIssue,
  schema: unknown,
  data: unknown,
  locate: Locate | undefined,
  keyOf?: { readonly key: unknown },
): readonly SchemaDiagnostic[] {
  const at = (
    path: readonly PathKey[],
    message: string,
    hint: string,
    code: string,
  ): SchemaDiagnostic => ({
    path: formatSchemaPath(path),
    code,
    category: "correctness",
    message: `${formatSchemaPath(path) || "(root)"}: ${message}`,
    hint,
    line: locate?.(path),
  });
  const path = plainPath(issue.path);
  const value = keyOf ? keyOf.key : valueAt(data, path);
  const target = () => (keyOf ? undefined : schemaAt(schema, path, data));

  switch (issue.code) {
    case "unrecognized_keys": {
      const allowed = objectKeys(target());
      return issue.keys.map((key) => {
        const guess = closestMatch(key, allowed);
        const list = allowed.length > 0 ? `Allowed keys: ${allowed.join(", ")}.` : "";
        const hint = [guess ? `Did you mean "${guess}"?` : "", list, `Remove "${key}".`]
          .filter(Boolean)
          .join(" ");
        return {
          ...at(path, `unknown key "${key}"`, hint, "UNKNOWN_KEY"),
          line: locate?.([...path, key]),
        };
      });
    }
    case "invalid_type": {
      const expected = issue.expected === "int" ? "integer" : issue.expected;
      if (value === undefined && path.length > 0) {
        const key = path[path.length - 1] as PathKey;
        const parent = path.slice(0, -1);
        if (typeof key === "string") {
          const example = exampleValue(target(), expected);
          return [
            {
              ...at(
                parent,
                `missing required key "${key}"`,
                `Add "${key}: ${example}".`,
                "INVALID_TYPE",
              ),
              line: locate?.(parent),
            },
          ];
        }
      }
      const example = exampleValue(target(), expected);
      return [
        at(
          path,
          `expected ${expected}, got ${describeValue(value)}`,
          `Use ${article(expected)}, for example ${example}.`,
          "INVALID_TYPE",
        ),
      ];
    }
    case "too_big":
    case "too_small":
      return [describeBound(issue, value, target(), at)];
    case "invalid_value": {
      const inner = target();
      if (typeName(inner) === "literal") return [describeLiteral(issue, path, value, locate, at)];
      const options = issue.values.map(String);
      const key = path[path.length - 1];
      if (value === undefined && typeof key === "string") {
        const parent = path.slice(0, -1);
        return [
          {
            ...at(
              parent,
              `missing required key "${key}"`,
              `Add "${key}: ${exampleValue(inner, undefined)}".`,
              "INVALID_TYPE",
            ),
            line: locate?.(parent),
          },
        ];
      }
      if (typeof value !== "string") {
        return [
          at(
            path,
            `expected ${options.map((option) => `'${option}'`).join(" | ")}, got ${describeValue(value)}`,
            validValuesHint(undefined, options),
            "INVALID_TYPE",
          ),
        ];
      }
      return [
        at(
          path,
          `${JSON.stringify(value)} is not a valid value`,
          validValuesHint(value, options),
          "INVALID_ENUM",
        ),
      ];
    }
    case "invalid_key": {
      const key = path[path.length - 1];
      return issue.issues.flatMap((inner) =>
        describeIssue({ ...inner, path: [...path] }, schema, data, locate, { key }),
      );
    }
    case "invalid_union":
      if (issue.discriminator !== undefined)
        return [describeDiscriminator(issue, path, value, locate, at)];
      return describeUnion(issue, path, value, schema, data, locate, at);
    case "invalid_format": {
      const custom = isDefaultMessage(issue) ? undefined : issue.message;
      return [
        at(
          path,
          `${describeValue(value)} is not valid (${issue.format})`,
          custom ?? "Match the expected format.",
          "INVALID_STRING",
        ),
      ];
    }
    case "custom": {
      const split = /^(.*?)\s*Fix:\s*(.*)$/s.exec(issue.message);
      const message = (split?.[1] || issue.message).trim();
      const fixText = split?.[2]?.trim();
      const hint = fixText
        ? fixText.charAt(0).toUpperCase() + fixText.slice(1)
        : `Adjust ${formatSchemaPath(path) || "the document"}.`;
      return [at(path, message, hint, "INVALID_CUSTOM")];
    }
    default:
      return [
        at(
          path,
          issue.message,
          `Fix the value at ${formatSchemaPath(path) || "the document root"}.`,
          "SCHEMA_VALIDATION",
        ),
      ];
  }
}

type DiagnosticAt = (
  path: readonly PathKey[],
  message: string,
  hint: string,
  code: string,
) => SchemaDiagnostic;

function describeLiteral(
  issue: z.core.$ZodIssueInvalidValue,
  path: readonly PathKey[],
  value: unknown,
  locate: Locate | undefined,
  at: DiagnosticAt,
): SchemaDiagnostic {
  const expected = issue.values[0];
  const key = path[path.length - 1];
  if (value === undefined && typeof key === "string") {
    const parent = path.slice(0, -1);
    return {
      ...at(
        parent,
        `missing required key "${key}"`,
        `Add "${key}: ${String(expected)}".`,
        "INVALID_LITERAL",
      ),
      line: locate?.(parent),
    };
  }
  return at(
    path,
    `expected ${JSON.stringify(expected)}, got ${describeValue(value)}`,
    `Set it to ${JSON.stringify(expected)}.`,
    "INVALID_LITERAL",
  );
}

function describeDiscriminator(
  issue: z.core.$ZodIssueInvalidUnion,
  path: readonly PathKey[],
  value: unknown,
  locate: Locate | undefined,
  at: DiagnosticAt,
): SchemaDiagnostic {
  const options = ((issue as { options?: readonly unknown[] }).options ?? []).map(String);
  const key = path[path.length - 1];
  if (value === undefined && typeof key === "string") {
    const parent = path.slice(0, -1);
    return {
      ...at(
        parent,
        `missing required key "${key}"`,
        `Add "${key}: ${options[0] ?? "<value>"}". ${validValuesHint(undefined, options)}`,
        "INVALID_DISCRIMINATOR",
      ),
      line: locate?.(parent),
    };
  }
  return at(
    path,
    `${describeValue(value)} is not a valid value`,
    validValuesHint(typeof value === "string" ? value : undefined, options),
    "INVALID_DISCRIMINATOR",
  );
}

const DEFAULT_MESSAGES = z.locales.en();

function isDefaultMessage(issue: z.core.$ZodIssue): boolean {
  const fallback = DEFAULT_MESSAGES.localeError(issue as never);
  return issue.message === (typeof fallback === "string" ? fallback : fallback?.message);
}

function isInfinityLiteral(issue: z.core.$ZodIssue | undefined): boolean {
  return (
    issue?.code === "invalid_value" &&
    issue.values.every((value) => value === Infinity || value === -Infinity)
  );
}

/** Unions nest (a bound is a number or an infinity literal); present them as one flat set of alternatives. */
function numericAlternatives(
  branches: readonly (readonly z.core.$ZodIssue[])[],
): readonly (readonly z.core.$ZodIssue[])[] {
  const flat = branches.flatMap((branch) => {
    const only = branch.length === 1 ? branch[0] : undefined;
    return only?.code === "invalid_union" && only.discriminator === undefined
      ? numericAlternatives(only.errors)
      : [branch];
  });
  const kept = flat.filter((branch) => !(branch.length === 1 && isInfinityLiteral(branch[0])));
  return kept.length > 0 ? kept : branches;
}

function describeUnion(
  issue: z.core.$ZodIssueInvalidUnion,
  path: readonly PathKey[],
  value: unknown,
  schema: unknown,
  data: unknown,
  locate: Locate | undefined,
  at: DiagnosticAt,
): readonly SchemaDiagnostic[] {
  const branches = numericAlternatives(issue.errors);
  const flat = branches.every((b) => b.length === 1 && b[0]?.code === "invalid_type");
  if (flat) {
    const expected = [
      ...new Set(branches.map((b) => (b[0] as z.core.$ZodIssueInvalidType).expected)),
    ];
    return [
      at(
        path,
        `expected ${expected.join(" or ")}, got ${describeValue(value)}`,
        `Use ${expected.map(article).join(" or ")}.`,
        "INVALID_UNION",
      ),
    ];
  }
  const absolute = branches.map((branch) =>
    branch.map((inner) => ({ ...inner, path: [...path, ...inner.path] })),
  );
  const sameKind = absolute.filter(
    (branch) =>
      !(
        branch.length === 1 &&
        branch[0]?.code === "invalid_type" &&
        branch[0].path.length === path.length
      ),
  );
  const pool = sameKind.length > 0 ? sameKind : absolute;
  const best = [...pool].sort((a, b) => a.length - b.length || deepest(b) - deepest(a))[0];
  return schemaDiagnostics(best ?? [], schema, data, locate);
}

function deepest(issues: readonly z.core.$ZodIssue[]): number {
  return Math.max(0, ...issues.map((i) => i.path.length));
}

function describeBound(
  issue: z.core.$ZodIssueTooBig | z.core.$ZodIssueTooSmall,
  value: unknown,
  schema: AnySchema | undefined,
  at: DiagnosticAt,
): SchemaDiagnostic {
  const big = issue.code === "too_big";
  const bound = big
    ? (issue as z.core.$ZodIssueTooBig).maximum
    : (issue as z.core.$ZodIssueTooSmall).minimum;
  const limit = `${bound}`;
  const adjective = big ? "above the maximum" : "below the minimum";
  const path = plainPath(issue.path);

  if (issue.origin === "number") {
    const range = numberRange(schema);
    const exclusive = issue.inclusive === false;
    return at(
      path,
      exclusive
        ? `${value} must be ${big ? "below" : "above"} ${limit}`
        : `${value} is ${adjective} ${limit}`,
      range ? `Allowed range: ${range}.` : `Use a value ${big ? "<=" : ">="} ${limit}.`,
      "BOUND_EXCEEDED",
    );
  }
  if (issue.origin === "string") {
    const length = typeof value === "string" ? value.length : 0;
    if (!big && bound === 1 && length === 0) {
      return at(path, "must not be empty", "Provide a non-empty value.", "BOUND_EXCEEDED");
    }
    return at(
      path,
      `length ${length} is ${adjective} ${limit}`,
      `Use ${big ? "at most" : "at least"} ${limit} characters.`,
      "BOUND_EXCEEDED",
    );
  }
  const count = Array.isArray(value) ? value.length : 0;
  return at(
    path,
    `has ${count} item${count === 1 ? "" : "s"}, ${big ? "maximum" : "minimum"} is ${limit}`,
    big ? `Keep at most ${limit} items.` : `Add at least ${limit} item${bound === 1 ? "" : "s"}.`,
    "BOUND_EXCEEDED",
  );
}

function numberChecks(schema: AnySchema | undefined): readonly NumberCheck[] {
  const checks = (schema?.def.checks ?? []) as ReadonlyArray<{ _zod: { def: NumberCheck } }>;
  return checks.map((c) => c._zod.def);
}

function numberRange(schema: AnySchema | undefined): string | undefined {
  const defs = numberChecks(schema);
  const min = defs.find((c) => c.check === "greater_than");
  const max = defs.find((c) => c.check === "less_than");
  const int = defs.some((c) => c.check === "number_format" && c.format?.includes("int"))
    ? " (integer)"
    : "";
  const lower = min ? `${min.inclusive === false ? ">" : ">="} ${min.value}` : "";
  const upper = max ? `${max.inclusive === false ? "<" : "<="} ${max.value}` : "";
  const parts = [lower, upper].filter(Boolean);
  return parts.length > 0 ? `${parts.join(" and ")}${int}` : undefined;
}

function validValuesHint(received: string | undefined, options: readonly string[]): string {
  const guess = received === undefined ? undefined : closestMatch(received, options);
  return `${guess ? `Did you mean "${guess}"? ` : ""}Valid values: ${options.join(", ")}.`;
}

function describeValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "object") return "an object";
  if (typeof value === "string") return `string ${JSON.stringify(value)}`;
  return `${typeof value} ${String(value)}`;
}

function article(type: string): string {
  return /^[aeiou]/.test(type) ? `an ${type}` : `a ${type}`;
}

function exampleValue(schema: AnySchema | undefined, expected: unknown): string {
  const inner = schema ? unwrap(schema) : undefined;
  switch (typeName(inner)) {
    case "string":
      return '"example"';
    case "number": {
      const min = numberChecks(inner).find((c) => c.check === "greater_than")?.value;
      return String(min !== undefined && min > 1 ? min : 1);
    }
    case "boolean":
      return "true";
    case "array":
      return "[]";
    case "object":
      return "{}";
    case "enum":
      return String(Object.values(inner?.def.entries as Record<string, unknown>)[0]);
    case "literal":
      return JSON.stringify((inner?.def.values as readonly unknown[] | undefined)?.[0]);
    default:
      break;
  }
  switch (expected) {
    case "string":
      return '"example"';
    case "number":
    case "integer":
      return "1";
    case "boolean":
      return "true";
    case "array":
      return "[]";
    case "object":
      return "{}";
    default:
      return "<value>";
  }
}

function typeName(schema: AnySchema | undefined): string | undefined {
  return schema?.def.type as string | undefined;
}

function unwrap(input: AnySchema): AnySchema {
  let schema = input;
  for (let i = 0; i < 20; i++) {
    const def = schema.def;
    let next: unknown;
    switch (typeName(schema)) {
      case "optional":
      case "nullable":
      case "default":
      case "prefault":
      case "nonoptional":
      case "catch":
      case "readonly":
        next = def.innerType;
        break;
      case "pipe":
        next = def.in;
        break;
      case "lazy":
        next = (def.getter as () => unknown)();
        break;
      default:
        return schema;
    }
    if (!next) return schema;
    schema = next as AnySchema;
  }
  return schema;
}

function unionOptions(schema: AnySchema): readonly AnySchema[] | undefined {
  const options = schema.def.options;
  if (Array.isArray(options)) return options as AnySchema[];
  return undefined;
}

function pickOption(options: readonly AnySchema[], data: unknown): readonly AnySchema[] {
  const scored = options.map((option) => {
    const result = (
      option as unknown as { safeParse(d: unknown): { success: boolean; error?: z.ZodError } }
    ).safeParse(data);
    return { option, score: result.success ? 0 : (result.error?.issues.length ?? 1) };
  });
  return scored.sort((a, b) => a.score - b.score).map((s) => s.option);
}

function schemaAt(schema: unknown, path: readonly PathKey[], data: unknown): AnySchema | undefined {
  if (!schema) return undefined;
  return resolve(schema as AnySchema, path, 0, data);
}

function resolve(
  input: AnySchema,
  path: readonly PathKey[],
  index: number,
  data: unknown,
): AnySchema | undefined {
  const schema = unwrap(input);
  const level = valueAt(data, path.slice(0, index));
  const options = unionOptions(schema);
  if (options) {
    for (const option of pickOption(options, level)) {
      const found = resolve(option, path, index, data);
      if (found) return found;
    }
    return undefined;
  }
  if (index === path.length) return schema;
  const key = path[index] as PathKey;
  let child: unknown;
  switch (typeName(schema)) {
    case "object":
      child = (schema.def.shape as Record<string, unknown>)[String(key)];
      break;
    case "array":
      child = schema.def.element;
      break;
    case "record":
      child = schema.def.valueType;
      break;
    case "tuple":
      child = (schema.def.items as unknown[])[Number(key)];
      break;
    default:
      return undefined;
  }
  return child ? resolve(child as AnySchema, path, index + 1, data) : undefined;
}

function objectKeys(schema: AnySchema | undefined): readonly string[] {
  if (!schema || typeName(schema) !== "object") return [];
  return Object.keys(schema.def.shape as Record<string, unknown>);
}

function valueAt(data: unknown, path: readonly PathKey[]): unknown {
  let current = data;
  for (const key of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<PathKey, unknown>)[key];
  }
  return current;
}
