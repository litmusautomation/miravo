import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { AssetRuntime, ContentCatalog, TemplateLoaderFn } from "@miravo/core";
import {
  loadAssetModel,
  loadTemplate as loadTemplateAsync,
  parseAssetModelText,
  parseTemplateText,
  stationMemberDefs,
  validateTemplateInputs,
  validateTemplateLifecycle,
  validateTemplateParameters,
} from "@miravo/core";
import type {
  AssetModel,
  CatalogTemplate,
  MiravoTemplate,
  ResolvedTemplateBundle,
  TemplateBundleSummary,
} from "@miravo/shared";
import {
  ASSET_MODEL_FILE_EXTENSION,
  buildTemplateAssetPrefix,
  closestMatch,
  MiravoError,
  resolveProtocolScope,
  resolveTemplateLimits,
  scopeTemplateAssetIds,
  TEMPLATE_FILE_EXTENSION,
  templateAlreadyLoadedError,
  writtenAssetIds,
} from "@miravo/shared";
import { isTemplatePathLike, listCatalogTemplates } from "../../lib/template-locator.ts";
import {
  buildUNSBasePath,
  collectReferencedModels,
  forEachAssetAssignment,
  templateIdForEntry,
} from "../../lib/template-utils.ts";

interface RuntimeTemplateBundle extends ResolvedTemplateBundle {
  readonly modelRoots: readonly string[];
}

interface RuntimeTemplateBundleMapOptions {
  readonly onInvalidTemplateBundle?: (message: string) => void;
}

/**
 * Build the sync resolver map used by runtime loadTemplate commands.
 * The engine loader is synchronous, so template bundle discovery happens once at boot.
 */
export async function buildRuntimeTemplateBundleMap(
  contentCatalog: ContentCatalog,
  options: RuntimeTemplateBundleMapOptions = {},
): Promise<Map<string, RuntimeTemplateBundle>> {
  const builtinModelRoots = await contentCatalog.listBuiltinModelRoots();
  const map = new Map<string, RuntimeTemplateBundle>();
  const bundles = await contentCatalog.listResolvedTemplateBundles({
    skipInvalid: true,
    onSkippedTemplateBundle: ({ source, bundleRoot, message }) => {
      options.onInvalidTemplateBundle?.(
        `Skipping ${source} template bundle "${bundleRoot}": ${message}`,
      );
    },
  });

  for (const bundle of bundles) {
    if (map.has(bundle.id)) continue;
    const resolved = toResolvedTemplateBundle({
      id: bundle.id,
      source: bundle.source,
      path: bundle.bundleRoot,
    });
    map.set(bundle.id, { ...resolved, modelRoots: [resolved.bundleRoot, ...builtinModelRoots] });
  }
  return map;
}

export async function buildCatalogTemplates(
  contentCatalog: ContentCatalog,
): Promise<readonly CatalogTemplate[]> {
  const templates = await listCatalogTemplates(contentCatalog);
  return uniqueCatalogTemplatesById(
    templates.map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description ?? null,
      category: "Industrial",
      models: template.modelNames,
      assetCount: template.totalAssetCount,
      memberCount: 0,
      source: template.source.kind,
    })),
  );
}

export async function registerCatalogModelFromCatalog(
  contentCatalog: ContentCatalog,
  runtime: AssetRuntime,
  modelName: string,
): Promise<void> {
  const bundles = await contentCatalog.listTemplateBundles({
    includeModels: false,
    skipInvalid: true,
  });

  for (const bundle of bundles) {
    if (bundle.source === "builtin") continue;
    const candidate = join(bundle.path, `${modelName}${ASSET_MODEL_FILE_EXTENSION}`);
    if (!(await Bun.file(candidate).exists())) continue;

    const template = await loadTemplateAsync(
      join(bundle.path, `${basename(bundle.id)}${TEMPLATE_FILE_EXTENSION}`),
    );
    const limits = resolveTemplateLimits(template);
    const model = await loadAssetModel(candidate, {
      maxMembersPerModel: limits.maxMembersPerModel,
    });
    if (model.model.name !== modelName) {
      throw new MiravoError(
        `Asset filename "${basename(candidate)}" does not match model.name "${model.model.name}".`,
        `Rename the file to "${model.model.name}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${modelName}".`,
      );
    }
    runtime.registerModel(model);
    return;
  }

  const modelPath = await contentCatalog.resolveBuiltinModel(modelName);
  runtime.registerModel(await loadAssetModel(modelPath));
}

function assertNoAssetClashes(
  template: MiravoTemplate,
  written: ReadonlyMap<string, string>,
  runtime: AssetRuntime,
): void {
  const ownerOf = (templateId: string | undefined) =>
    templateId === undefined ? "a standalone asset" : `template "${templateId}"`;
  const ownerByPath = new Map<string, string>();
  for (const asset of runtime.getAssets().values())
    ownerByPath.set(asset.browsePath.join("/"), ownerOf(asset.templateId));
  const clashes: string[] = [];
  forEachAssetAssignment(template, (area, line, assignment) => {
    if (!assignment.id) return;
    const owner = runtime.getAssets().get(assignment.id);
    if (owner) {
      clashes.push(`id "${assignment.id}" (${ownerOf(owner.templateId)})`);
      return;
    }
    const path = `${buildUNSBasePath(template, area.name, line.name)}/${written.get(assignment.id)}`;
    const pathOwner = ownerByPath.get(path);
    if (pathOwner) clashes.push(`path "${path}" (${pathOwner})`);
  });
  if (clashes.length === 0) return;
  throw new MiravoError(
    `Asset ids or paths already in use: ${clashes.join(", ")}.`,
    "Rename these ids in your template, or unload the template that owns them.",
  );
}

export function createRuntimeTemplateLoader(
  bundles: Map<string, RuntimeTemplateBundle>,
): TemplateLoaderFn {
  const builtinModelRoots = collectBuiltinModelRoots(bundles);

  return (templateIdentifier, runtime, loaded) => {
    const { templatePath, catalogBundleId, modelRoots } = resolveRuntimeTemplate(
      templateIdentifier,
      bundles,
      builtinModelRoots,
    );

    return runtime.loadAtomically(() => {
      const entryText = readTemplateText(templatePath);
      const parsed = parseTemplateText(entryText, templatePath);
      const templateId = templateIdForEntry(templatePath, parsed, catalogBundleId);
      const template = scopeTemplateAssetIds(parsed, templateId);
      const written = writtenAssetIds(parsed, templateId);
      const existing = loaded.get(templateId);
      if (existing) {
        throw templateAlreadyLoadedError(templateId, {
          loaded: realPath(existing.templatePath),
          requested: realPath(templatePath),
        });
      }
      const referencedModels = registerTemplateModels(templatePath, template, runtime, modelRoots);
      assertTemplateAssignments(templatePath, template, referencedModels, modelRoots);

      const allAssetIds: string[] = [];
      assertNoAssetClashes(template, written, runtime);
      runtime.lines.validate(template);
      for (const area of template.areas)
        for (const line of area.lines)
          for (const station of line.flow?.stations ?? []) {
            const assignment = line.assets.find((a) => a.id === station.asset);
            const model = assignment && runtime.getModel(assignment.model);
            if (model) stationMemberDefs(model.memberDefs);
          }
      runtime.lines.configure(template);

      runtime.setTemplateRandomFaults(templateId, template.settings?.random_faults ?? true);
      forEachAssetAssignment(template, (area, line, assignment) => {
        const unsBasePath = buildUNSBasePath(template, area.name, line.name);
        const spawned = runtime.spawn(assignment.model, assignment.count, {
          ...(assignment.id
            ? { assetName: assignment.id, browseName: written.get(assignment.id) }
            : { assetPrefix: buildTemplateAssetPrefix(templateId, assignment.model) }),
          variation: assignment.variation,
          unsBasePath,
          protocolScope: resolveProtocolScope({ template, area, line, asset: assignment }),
          ...(assignment.parameters !== undefined
            ? { parameterOverrides: assignment.parameters }
            : {}),
          ...(assignment.inputs !== undefined ? { inputBindings: assignment.inputs } : {}),
          ...(assignment.display !== undefined ? { displayName: assignment.display.name } : {}),
          ...(assignment.starting_hours !== undefined
            ? { startingHours: assignment.starting_hours }
            : {}),
          ...(assignment.maintenance !== undefined ? { maintenance: assignment.maintenance } : {}),
          templateId,
        });
        for (const node of spawned) {
          allAssetIds.push(node.id);
        }
      });

      return {
        templateId,
        templateName: template.name,
        templatePath,
        entryHash: hashTemplateText(entryText),
        assetIds: allAssetIds,
        models: [...referencedModels],
        areas: template.areas.map((area) => ({
          name: area.name,
          lines: area.lines.map((line) => line.name),
        })),
        pipes: (template.pipes ?? []).map((pipe) => ({
          from: pipe.from,
          to: pipe.to,
          medium: pipe.medium,
        })),
        connections: [],
      };
    });
  };
}

function resolveRuntimeTemplate(
  templateIdentifier: string,
  bundles: Map<string, RuntimeTemplateBundle>,
  builtinModelRoots: readonly string[],
): {
  readonly templatePath: string;
  readonly catalogBundleId?: string | undefined;
  readonly modelRoots: readonly string[];
} {
  if (isTemplatePathLike(templateIdentifier)) {
    const resolvedInput = resolve(templateIdentifier);
    const stats = statSync(resolvedInput);
    const templatePath = resolvePathTemplateSync(templateIdentifier);
    const matchedTemplateBundle = findRuntimeTemplateBundleByPath(
      bundles,
      stats.isDirectory() ? resolvedInput : templatePath,
      templatePath,
    );
    return {
      templatePath,
      catalogBundleId: matchedTemplateBundle?.id,
      modelRoots: matchedTemplateBundle
        ? matchedTemplateBundle.modelRoots
        : [...new Set([dirname(resolve(templatePath)), ...builtinModelRoots])],
    };
  }

  const bundle = bundles.get(templateIdentifier);
  if (!bundle) {
    const ids = [...bundles.keys()].sort((a, b) => a.localeCompare(b));
    throw new MiravoError(
      `Template "${templateIdentifier}" not found.`,
      `Available template bundles: ${ids.join(", ") || "(none)"}`,
    );
  }
  return {
    templatePath: bundle.entryPath,
    catalogBundleId: bundle.id,
    modelRoots: bundle.modelRoots,
  };
}

function findRuntimeTemplateBundleByPath(
  bundles: Map<string, RuntimeTemplateBundle>,
  resolvedInput: string,
  templatePath: string,
): RuntimeTemplateBundle | undefined {
  const entry = realPath(templatePath);
  const root = realPath(resolvedInput);
  for (const bundle of bundles.values()) {
    if (realPath(bundle.entryPath) === entry || realPath(bundle.bundleRoot) === root) {
      return bundle;
    }
  }
  return undefined;
}

function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function collectBuiltinModelRoots(bundles: Map<string, RuntimeTemplateBundle>): readonly string[] {
  const roots = new Set<string>();
  for (const bundle of bundles.values()) {
    for (const root of bundle.modelRoots.slice(1)) {
      roots.add(root);
    }
  }
  return [...roots];
}

function uniqueCatalogTemplatesById(
  templates: readonly CatalogTemplate[],
): readonly CatalogTemplate[] {
  const seen = new Set<string>();
  const result: CatalogTemplate[] = [];
  for (const template of templates) {
    if (seen.has(template.id)) continue;
    seen.add(template.id);
    result.push(template);
  }
  return result;
}

function resolvePathTemplateSync(templateIdentifier: string): string {
  const resolved = resolve(templateIdentifier);
  const stats = statSync(resolved);
  if (!stats.isDirectory()) return resolved;

  const entries = readdirSync(resolved).filter((entry) => entry.endsWith(TEMPLATE_FILE_EXTENSION));
  if (entries.length !== 1) {
    throw new MiravoError(
      `Template bundle folder "${resolved}" contains ${entries.length} .miravo.yaml files.`,
      "Keep exactly one .miravo.yaml file at the template bundle folder root.",
    );
  }
  return join(resolved, entries[0] ?? "");
}

function readTemplateText(templatePath: string): string {
  try {
    return readFileSync(templatePath, "utf-8");
  } catch (err) {
    throw new MiravoError(
      `Failed to load template "${templatePath}".`,
      err instanceof Error ? err.message : "Check that the file exists and is readable.",
    );
  }
}

function hashTemplateText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function toResolvedTemplateBundle(
  bundle: Pick<TemplateBundleSummary, "id" | "source" | "path">,
): ResolvedTemplateBundle {
  return {
    id: bundle.id,
    source: bundle.source,
    bundleRoot: bundle.path,
    entryPath: join(bundle.path, `${basename(bundle.id)}${TEMPLATE_FILE_EXTENSION}`),
  };
}

/**
 * Register the model `modelName` from the first search path that has it. The file is read on every
 * load, so a template reloaded after its model file changed runs the new model. A model that
 * running assets use keeps its definition: one that changed on disk while they run is refused.
 */
export function registerModelFromSearchPaths(
  runtime: AssetRuntime,
  modelName: string,
  searchPaths: readonly string[],
  maxMembersPerModel?: number,
): void {
  const { path: modelPath, content: modelContent } = loadModelSync(modelName, searchPaths);
  try {
    const model = parseAssetModelText(modelContent, modelPath, { maxMembersPerModel });
    if (runtime.getModel(modelName)) {
      if (runtime.isRegistered(model)) return;
      const users = [...runtime.getAssets().values()].filter((a) => a.assetType === modelName);
      if (users.length > 0)
        throw new MiravoError(
          `Model "${modelName}" in "${modelPath}" differs from the one ${users.length} running asset(s) use, such as "${users[0]?.id}".`,
          "Unload the template those assets belong to, then load this one; or give the changed model another name.",
        );
    }
    runtime.registerModel(model);
  } catch (err) {
    if (err instanceof MiravoError) throw err;
    throw new MiravoError(
      `Failed to load model "${modelName}" from "${modelPath}".`,
      err instanceof Error ? err.message : "Check that the model file is valid YAML.",
    );
  }
}

function registerTemplateModels(
  templatePath: string,
  template: MiravoTemplate,
  runtime: AssetRuntime,
  modelRoots: readonly string[] = [dirname(resolve(templatePath))],
): readonly string[] {
  const referencedModels = collectReferencedModels(template);
  const { maxMembersPerModel } = resolveTemplateLimits(template);
  for (const modelName of referencedModels) {
    registerModelFromSearchPaths(runtime, modelName, modelRoots, maxMembersPerModel);
  }
  return [...referencedModels];
}

function assertTemplateAssignments(
  templatePath: string,
  template: MiravoTemplate,
  modelNames: readonly string[],
  modelRoots: readonly string[],
): void {
  const { maxMembersPerModel } = resolveTemplateLimits(template);
  const models = new Map<string, AssetModel>();
  for (const name of modelNames) {
    const { path, content } = loadModelSync(name, modelRoots);
    models.set(name, parseAssetModelText(content, path, { maxMembersPerModel }));
  }
  const errors = [
    ...validateTemplateParameters(template, models, templatePath),
    ...validateTemplateInputs(template, models, templatePath),
    ...validateTemplateLifecycle(template, models, templatePath),
  ].filter((issue) => issue.severity === "error");
  const [first] = errors;
  if (first)
    throw new MiravoError(first.message, first.fix ?? "Fix the template and load it again.");
}

function loadModelSync(
  modelName: string,
  searchPaths: readonly string[],
): { path: string; content: string } {
  for (const dir of searchPaths) {
    const candidate = resolve(dir, `${modelName}${ASSET_MODEL_FILE_EXTENSION}`);
    try {
      return { path: candidate, content: readFileSync(candidate, "utf-8") };
    } catch {}
  }
  const known = searchPaths.flatMap((dir) => {
    try {
      return readdirSync(dir)
        .filter((entry) => entry.endsWith(ASSET_MODEL_FILE_EXTENSION))
        .map((entry) => basename(entry, ASSET_MODEL_FILE_EXTENSION));
    } catch {
      return [];
    }
  });
  const suggestion = closestMatch(modelName, known);
  throw new MiravoError(
    `Model "${modelName}" not found in search paths.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
    `Searched: ${searchPaths.join(", ")}. Ensure the model file exists as "${modelName}${ASSET_MODEL_FILE_EXTENSION}".`,
  );
}
