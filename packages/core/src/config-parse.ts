import { basename } from "node:path";
import type { SafeParseSchema, SchemaDiagnostic } from "@miravo/shared";
import { ConfigValidationError, schemaDiagnostics } from "@miravo/shared";
import { isMap, isScalar, isSeq, LineCounter, type Node, parseDocument } from "yaml";

type PathKey = string | number;

/**
 * Parse YAML text and validate it against `schema`. Reports every schema issue
 * (not just the first) with a path, a 1-based line and an actionable hint.
 *
 * @throws ConfigValidationError on YAML syntax errors or schema failures.
 */
export function parseConfigText<T>(
  text: string,
  path: string,
  schema: SafeParseSchema<T>,
  label: string,
): T {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });

  if (doc.errors.length > 0) {
    const diagnostics: SchemaDiagnostic[] = doc.errors.map((error) => ({
      path: "",
      message: `YAML syntax error: ${error.message.split("\n")[0]?.replace(/ at line \d+, column \d+:?$/, "")}`,
      hint: "Check the YAML syntax. Ensure proper indentation (2 spaces) and no tabs.",
      line: error.linePos?.[0]?.line,
    }));
    throw buildError(path, label, diagnostics);
  }

  const data: unknown = doc.toJS();
  const result = schema.safeParse(data);
  if (result.success) return result.data;

  const diagnostics = schemaDiagnostics(result.error.issues, schema, data, (keys) =>
    lineOf(doc.contents, keys, lineCounter),
  );
  throw buildError(path, label, diagnostics);
}

function buildError(
  path: string,
  label: string,
  diagnostics: readonly SchemaDiagnostic[],
): ConfigValidationError {
  const file = basename(path);
  const where = (d: SchemaDiagnostic) => (d.line === undefined ? "" : `line ${d.line}: `);
  const [only] = diagnostics;
  const single = diagnostics.length === 1 && only !== undefined;
  const message = single
    ? `Invalid ${label} "${file}", ${where(only)}${only.message}`
    : `Invalid ${label} "${file}" (${diagnostics.length} errors):\n${diagnostics
        .map((d) => `  - ${where(d)}${d.message}`)
        .join("\n")}`;
  const fix = single
    ? only.hint
    : `Per error:\n${diagnostics.map((d) => `  - ${where(d)}${d.hint}`).join("\n")}`;
  return new ConfigValidationError({
    message,
    fix,
    filePath: path,
    fieldPath: only?.path || undefined,
    diagnostics,
  });
}

function lineOf(
  contents: unknown,
  keys: readonly PathKey[],
  lineCounter: LineCounter,
): number | undefined {
  let node: unknown = contents;
  let anchor: Node | undefined = isYamlNode(node) ? node : undefined;
  for (const key of keys) {
    if (isMap(node)) {
      const pair = node.items.find((p) => isScalar(p.key) && String(p.key.value) === String(key));
      if (!pair) break;
      anchor = isYamlNode(pair.key) ? pair.key : anchor;
      node = pair.value;
    } else if (isSeq(node)) {
      const item: unknown = node.items[Number(key)];
      if (item === undefined) break;
      anchor = isYamlNode(item) ? item : anchor;
      node = item;
    } else {
      break;
    }
  }
  const start = anchor?.range?.[0];
  return start === undefined ? undefined : lineCounter.linePos(start).line;
}

function isYamlNode(node: unknown): node is Node {
  return isScalar(node) || isMap(node) || isSeq(node);
}

/** Map of model name to the 1-based line of its first `model:` reference in a template. */
export function modelReferenceLines(text: string): ReadonlyMap<string, number> {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });
  const lines = new Map<string, number>();
  const visit = (node: unknown): void => {
    if (isMap(node)) {
      for (const pair of node.items) {
        if (isScalar(pair.key) && pair.key.value === "model" && isScalar(pair.value)) {
          const start = pair.value.range?.[0];
          const name = String(pair.value.value);
          if (start !== undefined && !lines.has(name)) {
            lines.set(name, lineCounter.linePos(start).line);
          }
        } else {
          visit(pair.value);
        }
      }
    } else if (isSeq(node)) {
      for (const item of node.items) visit(item);
    }
  };
  visit(doc.contents);
  return lines;
}
