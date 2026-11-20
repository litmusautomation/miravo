import { basename, dirname, join, resolve } from "node:path";
import type {
  AssetModel,
  DiscoveredModel,
  DiscoveredTemplate,
  MiravoTemplate,
  SafeParseSchema,
  SchemaDiagnostic,
  ValidationIssue,
  ValidationResult,
} from "@miravo/shared";
import {
  ASSET_MODEL_FILE_EXTENSION,
  AssetModelSchema,
  ConfigNotFoundError,
  ConfigValidationError,
  createAssetModelSchema,
  MiravoTemplateSchema,
  ModelNotFoundError,
  resolveTemplateLimits,
  TEMPLATE_FILE_EXTENSION,
} from "@miravo/shared";
import { Glob } from "bun";
import { parse as parseYaml } from "yaml";
import { modelReferenceLines, parseConfigText } from "./config-parse.ts";
import { compileModel, ModelCompilationError } from "./model-compiler.ts";
import { validateTemplateInputs } from "./template-inputs.ts";
import { validateTemplateLifecycle } from "./template-lifecycle.ts";
import { validateTemplateParameters } from "./template-parameters.ts";

async function loadAndValidate<T>(
  path: string,
  schema: SafeParseSchema<T>,
  label: string,
): Promise<T> {
  const file = Bun.file(path);
  const exists = await file.exists();
  if (!exists) {
    throw new ConfigNotFoundError(path);
  }

  return parseConfigText(await file.text(), path, schema, label);
}

/**
 * Parse and validate .miravo.yaml text that is already in memory.
 * Same diagnostics as {@link loadTemplate}.
 *
 * @throws ConfigValidationError if YAML parsing or schema validation fails.
 */
function parseTemplateText(text: string, path: string): MiravoTemplate {
  return parseConfigText(text, path, MiravoTemplateSchema, "template");
}

interface LoadAssetModelOptions {
  readonly maxMembersPerModel?: number | undefined;
}

/**
 * Load and validate a .asset.yaml file. Parses YAML, validates against the
 * Miravo model Zod schema, and returns the typed model definition.
 *
 * @param path - Absolute or relative path to the .asset.yaml file.
 * @throws ConfigNotFoundError if the file doesn't exist.
 * @throws ConfigValidationError if YAML parsing fails or schema validation fails.
 */
function loadAssetModel(path: string, options: LoadAssetModelOptions = {}): Promise<AssetModel> {
  const schema =
    options.maxMembersPerModel === undefined
      ? AssetModelSchema
      : createAssetModelSchema({ maxMembersPerModel: options.maxMembersPerModel });
  return loadAndValidate(path, schema, "asset model");
}

/**
 * Parse and validate .asset.yaml text that is already in memory.
 * Same diagnostics as {@link loadAssetModel}.
 *
 * @throws ConfigValidationError if YAML parsing or schema validation fails.
 */
function parseAssetModelText(
  text: string,
  path: string,
  options: LoadAssetModelOptions = {},
): AssetModel {
  const schema =
    options.maxMembersPerModel === undefined
      ? AssetModelSchema
      : createAssetModelSchema({ maxMembersPerModel: options.maxMembersPerModel });
  return parseConfigText(text, path, schema, "asset model");
}

/**
 * Load and validate a .miravo.yaml template file. Parses YAML, validates against the
 * MiravoTemplate Zod schema, and returns the typed template definition.
 *
 * @param path - Absolute or relative path to the .miravo.yaml file.
 * @throws ConfigNotFoundError if the file doesn't exist.
 * @throws ConfigValidationError if YAML parsing fails or schema validation fails.
 */
function loadTemplate(path: string): Promise<MiravoTemplate> {
  return loadAndValidate(path, MiravoTemplateSchema, "template");
}

/**
 * Scan a directory for .asset.yaml files and return metadata for each valid model.
 * Invalid files are silently skipped (they will fail at load time with a clear error).
 *
 * @param dir - Absolute path to search for .asset.yaml files.
 * @returns Array of discovered model metadata, sorted by name.
 */
async function discoverModels(dir: string): Promise<readonly DiscoveredModel[]> {
  const results: DiscoveredModel[] = [];
  const glob = new Glob(`*${ASSET_MODEL_FILE_EXTENSION}`);
  const envGlob = new Glob(`*/*${ASSET_MODEL_FILE_EXTENSION}`);

  for await (const entry of glob.scan({ cwd: dir, absolute: true, onlyFiles: true })) {
    await collectDiscoveredModel(entry, results);
  }
  for await (const entry of envGlob.scan({ cwd: dir, absolute: true, onlyFiles: true })) {
    await collectDiscoveredModel(entry, results);
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

async function collectDiscoveredModel(entry: string, results: DiscoveredModel[]): Promise<void> {
  try {
    const model = await loadAssetModel(entry);
    results.push({
      path: entry,
      name: model.model.name,
      description: model.model.description,
      memberCount: Object.keys(model.members).length,
      methodCount: Object.keys(model.methods ?? {}).length,
      faultCount: model.faults?.length ?? 0,
      hasLifecycle: model.lifecycle !== undefined && model.lifecycle.stages.length > 0,
      lifecycleStageCount: model.lifecycle?.stages.length ?? 0,
    });
  } catch (err) {
    if (err instanceof ConfigValidationError || err instanceof ConfigNotFoundError) return;
    throw err;
  }
}

/**
 * Scan a directory for .miravo.yaml template files and return metadata for each valid template.
 * Invalid files are silently skipped.
 *
 * @param dir - Absolute path to search for .miravo.yaml files.
 * @returns Array of discovered template metadata, sorted by name.
 */
async function discoverTemplates(dir: string): Promise<readonly DiscoveredTemplate[]> {
  const results: DiscoveredTemplate[] = [];
  const glob = new Glob(`*${TEMPLATE_FILE_EXTENSION}`);
  const envGlob = new Glob(`*/*${TEMPLATE_FILE_EXTENSION}`);

  for await (const entry of glob.scan({ cwd: dir, absolute: true, onlyFiles: true })) {
    await collectDiscoveredTemplate(entry, results);
  }
  for await (const entry of envGlob.scan({ cwd: dir, absolute: true, onlyFiles: true })) {
    await collectDiscoveredTemplate(entry, results);
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

async function collectDiscoveredTemplate(
  entry: string,
  results: DiscoveredTemplate[],
): Promise<void> {
  try {
    const template = await loadTemplate(entry);
    let assetAssignmentCount = 0;
    let totalAssetCount = 0;
    const modelNames = new Set<string>();
    for (const area of template.areas) {
      for (const line of area.lines) {
        assetAssignmentCount += line.assets.length;
        for (const assignment of line.assets) {
          modelNames.add(assignment.model);
          totalAssetCount += assignment.count;
        }
      }
    }
    results.push({
      path: entry,
      id: basename(entry, TEMPLATE_FILE_EXTENSION),
      name: template.name,
      description: template.description,
      areaCount: template.areas.length,
      assetAssignmentCount: assetAssignmentCount,
      uniqueModelCount: modelNames.size,
      modelNames: [...modelNames],
      totalAssetCount: totalAssetCount,
    });
  } catch (err) {
    if (err instanceof ConfigValidationError || err instanceof ConfigNotFoundError) return;
    throw err;
  }
}

/**
 * Resolve a model name to an absolute .asset.yaml file path.
 * Search order is caller-specified paths (deduplicated). For template bundles, callers pass
 * sibling model roots before the shared built-in model root.
 *
 * @param modelName - The model name (without extension) as referenced in a template.
 * @param searchPaths - Ordered list of directories to search. Defaults to cwd only.
 * @returns Absolute path to the resolved .asset.yaml file.
 * @throws ModelNotFoundError if the model is not found in any search path.
 */
async function resolveModelPath(
  modelName: string,
  searchPaths?: readonly string[],
): Promise<string> {
  const rawPaths = searchPaths ?? [process.cwd()];
  const paths = [...new Set(rawPaths.map((p) => resolve(p)))];

  for (const dir of paths) {
    const candidate = join(dir, `${modelName}${ASSET_MODEL_FILE_EXTENSION}`);
    const exists = await Bun.file(candidate).exists();
    if (exists) return candidate;
  }

  throw new ModelNotFoundError(modelName, paths, await listModelNames(paths));
}

async function listModelNames(dirs: readonly string[]): Promise<readonly string[]> {
  const names = new Set<string>();
  const glob = new Glob(`*${ASSET_MODEL_FILE_EXTENSION}`);
  for (const dir of dirs) {
    try {
      for await (const entry of glob.scan({ cwd: dir, onlyFiles: true })) {
        names.add(basename(entry, ASSET_MODEL_FILE_EXTENSION));
      }
    } catch {}
  }
  return [...names];
}

function configErrorIssues(err: unknown, file: string, label: string): ValidationIssue[] {
  if (err instanceof ConfigValidationError && err.diagnostics.length > 0) {
    return err.diagnostics.map((d: SchemaDiagnostic) => ({
      severity: "error" as const,
      message: d.message,
      fix: d.hint,
      file,
      ...(d.line === undefined ? {} : { line: d.line }),
    }));
  }
  return [
    {
      severity: "error",
      message:
        err instanceof ModelCompilationError
          ? err.message
          : `Failed to load ${label}: ${err instanceof Error ? err.message : String(err)}`,
      fix:
        err instanceof ModelCompilationError
          ? err.fix
          : `Fix the ${label} file before validation can proceed.`,
      file,
    },
  ];
}

function rawAssetModelNames(text: string): readonly string[] {
  const names = new Set<string>();
  try {
    const root: unknown = parseYaml(text);
    const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
    const field = (value: unknown, key: string): unknown =>
      typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
    for (const area of list(field(root, "areas"))) {
      for (const line of list(field(area, "lines"))) {
        for (const asset of list(field(line, "assets"))) {
          const model = field(asset, "model");
          if (typeof model === "string" && model.length > 0) names.add(model);
        }
      }
    }
  } catch {}
  return [...names];
}

async function unknownModelIssues(
  modelNames: readonly string[],
  templateText: string,
  templatePath: string,
  searchPaths: readonly string[],
): Promise<ValidationIssue[]> {
  const paths = [...new Set(searchPaths.map((p) => resolve(p)))];
  const lines = modelReferenceLines(templateText);
  const issues: ValidationIssue[] = [];
  for (const modelName of modelNames) {
    try {
      await resolveModelPath(modelName, paths);
    } catch (err) {
      if (!(err instanceof ModelNotFoundError)) continue;
      const line = lines.get(modelName);
      issues.push({
        severity: "error",
        message: unknownModelMessage(modelName, err.suggestion),
        fix: unknownModelFix(modelName, err.suggestion, paths),
        file: templatePath,
        ...(line === undefined ? {} : { line }),
      });
    }
  }
  return issues;
}

function unknownModelMessage(modelName: string, suggestion: string | undefined): string {
  return `Model "${modelName}" referenced in template but not found.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`;
}

function unknownModelFix(
  modelName: string,
  suggestion: string | undefined,
  paths: readonly string[],
): string {
  return suggestion
    ? `Change the model to "${suggestion}", or create "${modelName}${ASSET_MODEL_FILE_EXTENSION}" next to the template.`
    : `Create "${modelName}${ASSET_MODEL_FILE_EXTENSION}" in one of: ${paths.join(", ")}.`;
}

/** Parsed models keyed by name — callers can reuse instead of re-parsing. */
interface FullValidationResult extends ValidationResult {
  readonly models: Map<string, AssetModel>;
}

/**
 * Cross-validate a Miravo template against its referenced asset models.
 * Checks that every model referenced in asset assignments can be found
 * on disk and loaded, and reports warnings for potential misconfigurations.
 *
 * @param templatePath - Absolute path to the .miravo.yaml file.
 * @param modelSearchPaths - Directories to search for models. Defaults to
 *   [template dir, cwd, built-in].
 * @returns Validation result with issues and parsed models.
 */
async function validateFullTemplate(
  templatePath: string,
  modelSearchPaths?: readonly string[],
): Promise<FullValidationResult> {
  const issues: ValidationIssue[] = [];
  const parsedModels = new Map<string, AssetModel>();
  const absTemplatePath = resolve(templatePath);

  let template: MiravoTemplate;
  let templateText = "";
  try {
    templateText = await Bun.file(absTemplatePath).text();
    template = parseTemplateText(templateText, absTemplatePath);
  } catch (err) {
    issues.push(...configErrorIssues(err, absTemplatePath, "template"));
    if (err instanceof ConfigValidationError) {
      issues.push(
        ...(await unknownModelIssues(
          rawAssetModelNames(templateText),
          templateText,
          absTemplatePath,
          modelSearchPaths
            ? [dirname(absTemplatePath), ...modelSearchPaths]
            : [dirname(absTemplatePath), process.cwd()],
        )),
      );
    }
    return { valid: false, templatePath: absTemplatePath, issues, models: parsedModels };
  }

  const templateDir = dirname(absTemplatePath);
  const rawPaths = modelSearchPaths
    ? [templateDir, ...modelSearchPaths]
    : [templateDir, process.cwd()];
  const paths = [...new Set(rawPaths.map((p) => resolve(p)))];

  const areaNames = new Set<string>();
  let totalAssetCount = 0;
  const referencedModels = new Set<string>();

  for (const area of template.areas) {
    if (areaNames.has(area.name)) {
      issues.push({
        severity: "error",
        message: `Duplicate area name "${area.name}" in template.`,
        fix: `Rename one of the areas named "${area.name}" to a unique name.`,
      });
    }
    areaNames.add(area.name);

    const lineNames = new Set<string>();
    for (const line of area.lines) {
      if (lineNames.has(line.name)) {
        issues.push({
          severity: "error",
          message: `Duplicate line name "${line.name}" in area "${area.name}".`,
          fix: `Rename one of the lines named "${line.name}" in area "${area.name}" to a unique name.`,
        });
      }
      lineNames.add(line.name);

      for (const assignment of line.assets) {
        referencedModels.add(assignment.model);
        totalAssetCount += assignment.count;
      }
    }
  }

  const limits = resolveTemplateLimits(template);

  if (totalAssetCount > limits.maxAssetCount) {
    issues.push({
      severity: "warning",
      message: `Total asset count ${totalAssetCount} exceeds configured maximum of ${limits.maxAssetCount}.`,
      fix: `Reduce total assets or increase settings.limits.max_asset_count in the template.`,
    });
  }

  const validationResults = await Promise.all(
    [...referencedModels].map(async (modelName) => {
      let modelPath: string | undefined;
      try {
        modelPath = await resolveModelPath(modelName, paths);
        const model = await loadAssetModel(modelPath, {
          maxMembersPerModel: limits.maxMembersPerModel,
        });
        compileModel(model);
        return { kind: "ok" as const, modelName, modelPath, model };
      } catch (err) {
        return { kind: "err" as const, modelName, modelPath, err };
      }
    }),
  );

  for (const result of validationResults) {
    if (result.kind === "ok") {
      const fileName = basename(result.modelPath, ASSET_MODEL_FILE_EXTENSION);
      if (fileName !== result.model.model.name) {
        issues.push({
          severity: "error",
          message: `Asset filename "${basename(result.modelPath)}" does not match model.name "${result.model.model.name}".`,
          fix: `Rename the file to "${result.model.model.name}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${fileName}".`,
        });
      }
      parsedModels.set(result.modelName, result.model);
      continue;
    }
    if (result.err instanceof ModelNotFoundError) {
      const line = modelReferenceLines(templateText).get(result.modelName);
      const suggestion = result.err.suggestion;
      issues.push({
        severity: "error",
        message: unknownModelMessage(result.modelName, suggestion),
        fix: unknownModelFix(result.modelName, suggestion, paths),
        file: absTemplatePath,
        ...(line === undefined ? {} : { line }),
      });
    } else {
      const modelPath = result.modelPath ?? absTemplatePath;
      issues.push(...configErrorIssues(result.err, modelPath, "asset model"));
    }
  }

  issues.push(...validateTemplateParameters(template, parsedModels, absTemplatePath));
  issues.push(...validateTemplateInputs(template, parsedModels, absTemplatePath));
  issues.push(...validateTemplateLifecycle(template, parsedModels, absTemplatePath));

  return {
    valid: issues.filter((i) => i.severity === "error").length === 0,
    templatePath: absTemplatePath,
    issues,
    models: parsedModels,
  };
}

export {
  discoverModels,
  discoverTemplates,
  loadAssetModel,
  loadTemplate,
  parseAssetModelText,
  parseTemplateText,
  resolveModelPath,
  validateFullTemplate,
};
