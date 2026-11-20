import { closestMatch, type SchemaDiagnostic } from "./schema-diagnostics.ts";

/**
 * Base error class for all Miravo errors. Every error includes an actionable
 * `fix` property with specific instructions on how to resolve the issue.
 */
export class MiravoError extends Error {
  readonly fix: string;
  readonly context?: string | undefined;

  constructor(message: string, fix: string, context?: string) {
    super(message);
    this.name = "MiravoError";
    this.fix = fix;
    this.context = context;
  }
}

/** Thrown when a .asset.yaml or .miravo.yaml file fails YAML parsing or Zod schema validation. */
export class ConfigValidationError extends MiravoError {
  readonly filePath?: string | undefined;
  readonly fieldPath?: string | undefined;
  /** One entry per schema issue, with path, line and hint. Empty for non-schema failures. */
  readonly diagnostics: readonly SchemaDiagnostic[];

  constructor(options: {
    message: string;
    fix: string;
    filePath?: string | undefined;
    fieldPath?: string | undefined;
    diagnostics?: readonly SchemaDiagnostic[] | undefined;
  }) {
    super(options.message, options.fix, options.filePath);
    this.name = "ConfigValidationError";
    this.filePath = options.filePath;
    this.fieldPath = options.fieldPath;
    this.diagnostics = options.diagnostics ?? [];
  }
}

/** Thrown when a referenced asset model name is not found in any search path. */
export class ModelNotFoundError extends MiravoError {
  /** Closest known model name, when one is a plausible typo fix. */
  readonly suggestion?: string | undefined;

  constructor(
    modelName: string,
    searchPaths: readonly string[],
    knownModels: readonly string[] = [],
  ) {
    const suggestion = closestMatch(modelName, knownModels);
    super(
      `Asset model "${modelName}" not found.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
      `Ensure a file named "${modelName}.asset.yaml" exists in one of these locations:\n${searchPaths.map((p) => `  - ${p}`).join("\n")}\n\nRun \`miravo models list\` to see available models.`,
    );
    this.name = "ModelNotFoundError";
    this.suggestion = suggestion;
  }
}

/** Thrown when a template identifier (id, name, or basename) is not found in any search path. */
export class TemplateNotFoundError extends MiravoError {
  constructor(input: string, searchedPaths: readonly string[]) {
    super(
      `Template "${input}" not found.`,
      `Ensure a template matching "${input}" exists in one of these locations:\n${searchedPaths.map((p) => `  - ${p}`).join("\n")}\n\nRun \`miravo templates list\` to see available templates.`,
    );
    this.name = "TemplateNotFoundError";
  }
}

/** Thrown when a template bundle folder does not follow the required layout. */
export class TemplateBundleLayoutError extends MiravoError {
  constructor(message: string, fix: string, context?: string) {
    super(message, fix, context);
    this.name = "TemplateBundleLayoutError";
  }
}

/** Thrown when a template bundle id cannot be resolved from any source layer. */
export class TemplateBundleNotFoundError extends MiravoError {
  constructor(input: string, searchedPaths: readonly string[]) {
    super(
      `Template bundle "${input}" not found.`,
      `Ensure a template bundle matching "${input}" exists in one of these locations:\n${searchedPaths.map((p) => `  - ${p}`).join("\n")}\n\nRun \`miravo templates list --source builtin\` to see built-in template bundles.`,
    );
    this.name = "TemplateBundleNotFoundError";
  }
}

/** Thrown when a .miravo.yaml template file path does not exist on disk. */
export class ConfigNotFoundError extends MiravoError {
  constructor(configPath: string) {
    super(
      `Template file not found: "${configPath}"`,
      "Check the file path and ensure it exists. Use 'miravo templates list' to see available templates, or pass a path to your .miravo.yaml.",
    );
    this.name = "ConfigNotFoundError";
  }
}

/** Thrown when a "$param.X" reference in a generator config cannot be resolved. */
export class ParameterReferenceError extends MiravoError {
  constructor(reference: string, modelName: string, availableParams: readonly string[]) {
    const example = availableParams[0] ?? "rated_rpm";
    super(
      `Unresolved parameter reference "${reference}" in model "${modelName}".`,
      `Available parameters: ${availableParams.join(", ")}.\nUse one of these with the "$param." prefix, e.g., "$param.${example}".`,
    );
    this.name = "ParameterReferenceError";
  }
}

/** Thrown when a generator has invalid configuration (e.g., missing correlated source). */
export class GeneratorConfigError extends MiravoError {
  constructor(memberName: string, modelName: string, message: string, fix: string) {
    super(`Member "${memberName}" in model "${modelName}": ${message}`, fix);
    this.name = "GeneratorConfigError";
  }
}

/** Thrown when a protocol adapter fails to start, publish, or stop. */
export class ProtocolAdapterError extends MiravoError {
  constructor(adapterName: string, message: string, fix: string) {
    super(`Protocol adapter "${adapterName}": ${message}`, fix);
    this.name = "ProtocolAdapterError";
  }
}

/** Normalizes unknown throwables into Error instances for consistent reporting. */
export function toError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
}

/** Best-effort extraction of Node-style error codes from unknown errors. */
export function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const { code } = error as { code?: unknown };
  return typeof code === "string" ? code : undefined;
}
