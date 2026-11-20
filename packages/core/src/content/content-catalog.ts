import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  ModelSummary,
  ResolvedModelPath,
  ResolvedTemplateBundle,
  TemplateBundleSummary,
} from "@miravo/shared";
import {
  ASSET_MODEL_FILE_EXTENSION,
  BUILTIN_MODELS_DIR,
  BUILTIN_TEMPLATE_BUNDLES_DIR,
  MIRAVO_HOME_ENV,
  ModelNotFoundError,
  resolveTemplateLimits,
  TEMPLATE_FILE_EXTENSION,
  TemplateBundleLayoutError,
  TemplateBundleNotFoundError,
  TemplateBundleSource,
} from "@miravo/shared";
import { Glob } from "bun";
import { loadAssetModel, loadTemplate } from "../config-loader.ts";

export interface ContentCatalogOptions {
  readonly cwd?: string;
  readonly miravoHome?: string;
}

function isPathLike(input: string): boolean {
  return (
    isAbsolute(input) ||
    input.includes("\\") ||
    input.startsWith(".") ||
    input.endsWith(TEMPLATE_FILE_EXTENSION)
  );
}

/** Resolves symlinks (e.g. macOS /var -> /private/var) so one directory has one spelling. */
function canonicalPath(input: string): string {
  const abs = resolve(input);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function relativeWithin(parent: string, child: string): string {
  return relative(canonicalPath(parent), canonicalPath(child));
}

function isInside(parent: string, child: string): boolean {
  const rel = relativeWithin(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function getDirectories(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((entry) => join(dir, entry))
    .filter((entry) => {
      try {
        return statSync(entry).isDirectory();
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.localeCompare(b));
}

async function listRootTemplateFiles(dir: string): Promise<readonly string[]> {
  if (!existsSync(dir)) return [];
  const glob = new Glob(`*${TEMPLATE_FILE_EXTENSION}`);
  const entries: string[] = [];
  for await (const entry of glob.scan({ cwd: dir, absolute: true, onlyFiles: true })) {
    entries.push(entry);
  }
  return entries.sort((a, b) => a.localeCompare(b));
}

async function listRootAssetModelFiles(dir: string): Promise<readonly string[]> {
  if (!existsSync(dir)) return [];
  const glob = new Glob(`*${ASSET_MODEL_FILE_EXTENSION}`);
  const entries: string[] = [];
  for await (const entry of glob.scan({ cwd: dir, absolute: true, onlyFiles: true })) {
    entries.push(entry);
  }
  return entries.sort((a, b) => a.localeCompare(b));
}

function layoutErrorForEntryCount(
  bundleRoot: string,
  entryPaths: readonly string[],
): TemplateBundleLayoutError {
  const fix =
    entryPaths.length === 0
      ? `Add one <name>${TEMPLATE_FILE_EXTENSION} file at the root of "${bundleRoot}", or run 'miravo init' there.`
      : `Keep exactly one ${TEMPLATE_FILE_EXTENSION} file at the template bundle folder root. Found: ${entryPaths.map((entry) => basename(entry)).join(", ")}.`;
  return new TemplateBundleLayoutError(
    `Template bundle folder "${bundleRoot}" contains ${entryPaths.length} ${TEMPLATE_FILE_EXTENSION} files.`,
    fix,
    bundleRoot,
  );
}

function sortBySourceThenId<
  T extends { readonly source: TemplateBundleSource; readonly id: string },
>(items: readonly T[]): readonly T[] {
  const order = new Map<TemplateBundleSource, number>([
    [TemplateBundleSource.Cwd, 0],
    [TemplateBundleSource.Personal, 1],
    [TemplateBundleSource.Namespace, 2],
    [TemplateBundleSource.Builtin, 3],
  ]);
  return [...items].sort((a, b) => {
    const sourceDelta = (order.get(a.source) ?? 99) - (order.get(b.source) ?? 99);
    return sourceDelta === 0 ? a.id.localeCompare(b.id) : sourceDelta;
  });
}

interface TemplateBundleListOptions {
  readonly skipInvalid?: boolean;
  readonly includeModels?: boolean;
  readonly onSkippedTemplateBundle?: (entry: {
    readonly source: TemplateBundleSource;
    readonly bundleRoot: string;
    readonly message: string;
  }) => void;
}

export function resolveMiravoHome(explicit?: string): string {
  if (explicit) return resolve(explicit);
  const envHome = Bun.env[MIRAVO_HOME_ENV];
  if (envHome && envHome.trim().length > 0) return resolve(envHome);
  return join(homedir(), ".miravo");
}

export class ContentCatalog {
  private readonly cwdDir: string;
  private readonly miravoHomeDir: string;
  private readonly personalTemplateBundlesDir: string;
  private readonly builtinTemplateBundlesDir: string;
  private readonly builtinModelsDir: string;
  private builtinModelsCache: readonly ModelSummary[] | null = null;

  constructor(options: ContentCatalogOptions = {}) {
    this.cwdDir = resolve(options.cwd ?? process.cwd());
    this.miravoHomeDir = resolveMiravoHome(options.miravoHome);
    this.personalTemplateBundlesDir = join(this.miravoHomeDir, "templates");
    this.builtinTemplateBundlesDir = getDefaultBuiltinTemplateBundlesDir();
    this.builtinModelsDir = getDefaultBuiltinModelsDir();
  }

  async listTemplateBundles(
    options: TemplateBundleListOptions = {},
  ): Promise<readonly TemplateBundleSummary[]> {
    const resolved = [
      ...(await this.listCwdTemplateBundles(options)),
      ...(await this.listPersonalTemplateBundles(options)),
      ...(await this.listNamespaceTemplateBundles(options)),
      ...(await this.listBuiltinTemplateBundles(options)),
    ];
    this.assertUniqueSourceIds(resolved);
    const includeModels = options.includeModels !== false;
    const summaries: TemplateBundleSummary[] = [];
    for (const bundle of resolved) {
      try {
        summaries.push(await this.toSummary(bundle, includeModels));
      } catch (error) {
        if (options.skipInvalid) {
          options.onSkippedTemplateBundle?.({
            source: bundle.source,
            bundleRoot: bundle.bundleRoot,
            message: error instanceof Error ? error.message : "Failed to load template bundle.",
          });
          continue;
        }
        throw error;
      }
    }
    return sortBySourceThenId(summaries);
  }

  /**
   * Same bundles and order as `listTemplateBundles({ includeModels: false })`, as resolved paths.
   * Built-in bundles ship validated, so only user bundles are parsed (to report invalid ones).
   * Parsing every built-in template at boot costs about 40 MB of RSS (YAML lexer JIT).
   */
  async listResolvedTemplateBundles(
    options: TemplateBundleListOptions = {},
  ): Promise<readonly ResolvedTemplateBundle[]> {
    const resolved = [
      ...(await this.listCwdTemplateBundles(options)),
      ...(await this.listPersonalTemplateBundles(options)),
      ...(await this.listNamespaceTemplateBundles(options)),
      ...(await this.listBuiltinTemplateBundles(options)),
    ];
    this.assertUniqueSourceIds(resolved);
    const valid: ResolvedTemplateBundle[] = [];
    for (const bundle of resolved) {
      if (bundle.source !== TemplateBundleSource.Builtin) {
        try {
          await this.toSummary(bundle, false);
        } catch (error) {
          if (!options.skipInvalid) throw error;
          options.onSkippedTemplateBundle?.({
            source: bundle.source,
            bundleRoot: bundle.bundleRoot,
            message: error instanceof Error ? error.message : "Failed to load template bundle.",
          });
          continue;
        }
      }
      valid.push(bundle);
    }
    return sortBySourceThenId(valid);
  }

  async resolveTemplateBundle(id: string): Promise<ResolvedTemplateBundle> {
    if (isPathLike(id)) {
      return this.resolvePathTemplateBundle(id);
    }

    const cwd = await this.tryResolveCwdTemplateBundle(id);
    if (cwd) return cwd;

    const personal = await this.tryResolvePersonalTemplateBundle(id);
    if (personal) return personal;

    const namespace = await this.tryResolveNamespaceTemplateBundle(id);
    if (namespace) return namespace;

    const builtin = await this.tryResolveTemplateBundleAtRoot(
      join(this.builtinTemplateBundlesDir, id),
      TemplateBundleSource.Builtin,
      id,
    );
    if (builtin) return builtin;

    const cwdFolder = await this.tryResolveTemplateBundleAtRoot(
      join(this.cwdDir, id),
      TemplateBundleSource.Cwd,
      id,
    );
    if (cwdFolder) return cwdFolder;

    throw new TemplateBundleNotFoundError(id, this.templateBundleSearchRoots());
  }

  async listTemplateBundleModels(bundleId: string): Promise<readonly ModelSummary[]> {
    const bundle = await this.resolveTemplateBundle(bundleId);
    return this.listModelsForResolved(bundle);
  }

  async listBuiltinModels(): Promise<readonly ModelSummary[]> {
    if (this.builtinModelsCache) return this.builtinModelsCache;
    const modelFiles = await listRootAssetModelFiles(this.builtinModelsDir);
    const models = await Promise.all(
      modelFiles.map((modelPath) =>
        this.summarizeModelPath({
          bundleId: "builtin",
          source: TemplateBundleSource.Builtin,
          modelPath,
        }),
      ),
    );
    this.builtinModelsCache = models.sort((a, b) => a.name.localeCompare(b.name));
    return this.builtinModelsCache;
  }

  /**
   * Directories holding built-in models, without parsing them. Use this instead of
   * `listBuiltinModels()` when only the search roots are needed: parsing every model costs
   * about 90 MB of RSS (YAML lexer JIT), which a start with `-t none` otherwise pays for nothing.
   */
  async listBuiltinModelRoots(): Promise<readonly string[]> {
    return (await listRootAssetModelFiles(this.builtinModelsDir)).length > 0
      ? [this.builtinModelsDir]
      : [];
  }

  async resolveBuiltinModel(modelName: string): Promise<string> {
    const modelPath = join(this.builtinModelsDir, `${modelName}${ASSET_MODEL_FILE_EXTENSION}`);
    if (!(await Bun.file(modelPath).exists())) {
      throw new ModelNotFoundError(modelName, [this.builtinModelsDir]);
    }

    const model = await loadAssetModel(modelPath);
    if (model.model.name !== modelName) {
      throw new TemplateBundleLayoutError(
        `Asset filename "${basename(modelPath)}" does not match model.name "${model.model.name}".`,
        `Rename the file to "${model.model.name}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${modelName}".`,
        modelPath,
      );
    }
    return modelPath;
  }

  private async listModelsForResolved(
    bundle: ResolvedTemplateBundle,
  ): Promise<readonly ModelSummary[]> {
    const modelFiles = await listRootAssetModelFiles(bundle.bundleRoot);
    const models: ModelSummary[] = [];
    const seen = new Set<string>();
    const template = await loadTemplate(bundle.entryPath);
    const limits = resolveTemplateLimits(template);

    for (const modelPath of modelFiles) {
      const model = await loadAssetModel(modelPath, {
        maxMembersPerModel: limits.maxMembersPerModel,
      });
      const fileName = basename(modelPath, ASSET_MODEL_FILE_EXTENSION);
      const modelName = model.model.name;
      if (fileName !== modelName) {
        throw new TemplateBundleLayoutError(
          `Asset filename "${basename(modelPath)}" does not match model.name "${modelName}".`,
          `Rename the file to "${modelName}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${fileName}".`,
          modelPath,
        );
      }
      if (seen.has(modelName)) {
        throw new TemplateBundleLayoutError(
          `Template bundle "${bundle.id}" contains duplicate model "${modelName}".`,
          `Keep one "${modelName}${ASSET_MODEL_FILE_EXTENSION}" file in ${bundle.bundleRoot}.`,
          bundle.bundleRoot,
        );
      }
      seen.add(modelName);
      models.push(this.toModelSummary(bundle.id, bundle.source, modelPath, model));
    }

    return models.sort((a, b) => a.name.localeCompare(b.name));
  }

  async resolveModelInBundle(bundleId: string, modelName: string): Promise<ResolvedModelPath> {
    const bundle = await this.resolveTemplateBundle(bundleId);
    const modelPath = join(bundle.bundleRoot, `${modelName}${ASSET_MODEL_FILE_EXTENSION}`);
    if (await Bun.file(modelPath).exists()) {
      const template = await loadTemplate(bundle.entryPath);
      const limits = resolveTemplateLimits(template);
      const model = await loadAssetModel(modelPath, {
        maxMembersPerModel: limits.maxMembersPerModel,
      });
      if (model.model.name !== modelName) {
        throw new TemplateBundleLayoutError(
          `Asset filename "${basename(modelPath)}" does not match model.name "${model.model.name}".`,
          `Rename the file to "${model.model.name}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${modelName}".`,
          modelPath,
        );
      }
      return { path: modelPath, source: "sibling" };
    }

    const builtinPath = join(this.builtinModelsDir, `${modelName}${ASSET_MODEL_FILE_EXTENSION}`);
    if (!(await Bun.file(builtinPath).exists())) {
      const known = [bundle.bundleRoot, this.builtinModelsDir]
        .flatMap((dir) => (existsSync(dir) ? readdirSync(dir) : []))
        .filter((entry) => entry.endsWith(ASSET_MODEL_FILE_EXTENSION))
        .map((entry) => basename(entry, ASSET_MODEL_FILE_EXTENSION));
      throw new ModelNotFoundError(modelName, [bundle.bundleRoot, this.builtinModelsDir], known);
    }
    return { path: await this.resolveBuiltinModel(modelName), source: "builtin" };
  }

  async listBuiltins(): Promise<readonly TemplateBundleSummary[]> {
    const resolved = await this.listBuiltinTemplateBundles();
    this.assertUniqueSourceIds(resolved);
    return sortBySourceThenId(
      await Promise.all(resolved.map((bundle) => this.toSummary(bundle, true))),
    );
  }

  async resolveBuiltin(id: string): Promise<ResolvedTemplateBundle> {
    const builtins = await this.listBuiltins();
    const match = builtins.find((bundle) => bundle.id === id);
    if (!match) {
      throw new TemplateBundleNotFoundError(id, [this.builtinTemplateBundlesDir]);
    }
    return this.resolveSummary(match);
  }

  async getTemplateBundleRoot(bundleId: string): Promise<string> {
    return (await this.resolveTemplateBundle(bundleId)).bundleRoot;
  }

  async hasCwdTemplateBundle(): Promise<boolean> {
    return (await this.listCwdTemplateBundles({ skipInvalid: true })).length > 0;
  }

  private async listCwdTemplateBundles(
    options: TemplateBundleListOptions = {},
  ): Promise<readonly ResolvedTemplateBundle[]> {
    const bundle = await this.loadTemplateBundleRoot(
      this.cwdDir,
      TemplateBundleSource.Cwd,
      options,
      this.cwdDir,
    );
    return bundle ? [bundle] : [];
  }

  private async listPersonalTemplateBundles(
    options: TemplateBundleListOptions = {},
  ): Promise<readonly ResolvedTemplateBundle[]> {
    const result: ResolvedTemplateBundle[] = [];
    for (const bundleRoot of getDirectories(this.personalTemplateBundlesDir)) {
      const bundle = await this.loadTemplateBundleRoot(
        bundleRoot,
        TemplateBundleSource.Personal,
        options,
      );
      if (bundle) {
        result.push(bundle);
      }
    }
    return result;
  }

  private async listNamespaceTemplateBundles(
    options: TemplateBundleListOptions = {},
  ): Promise<readonly ResolvedTemplateBundle[]> {
    const result: ResolvedTemplateBundle[] = [];
    for (const namespaceRoot of getDirectories(this.personalTemplateBundlesDir)) {
      const namespaceEntries = await listRootTemplateFiles(namespaceRoot);
      if (namespaceEntries.length > 0) continue;
      for (const bundleRoot of getDirectories(namespaceRoot)) {
        const namespace = basename(namespaceRoot);
        const bundle = await this.loadTemplateBundleRoot(
          bundleRoot,
          TemplateBundleSource.Namespace,
          options,
          `${namespace}/${basename(bundleRoot)}`,
        );
        if (!bundle) {
          continue;
        }
        result.push({ ...bundle, id: `${namespace}/${bundle.id}` });
      }
    }
    return result;
  }

  private async listBuiltinTemplateBundles(
    options: TemplateBundleListOptions = {},
  ): Promise<readonly ResolvedTemplateBundle[]> {
    const result: ResolvedTemplateBundle[] = [];
    for (const bundleRoot of getDirectories(this.builtinTemplateBundlesDir)) {
      const bundle = await this.loadTemplateBundleRoot(
        bundleRoot,
        TemplateBundleSource.Builtin,
        options,
      );
      if (bundle) {
        result.push(bundle);
      }
    }
    return result;
  }

  private async loadTemplateBundleRoot(
    bundleRoot: string,
    source: TemplateBundleSource,
    options: TemplateBundleListOptions = {},
    skipPath = bundleRoot,
  ): Promise<ResolvedTemplateBundle | null> {
    const entryPaths = await listRootTemplateFiles(bundleRoot);
    if (entryPaths.length === 0) return null;
    if (entryPaths.length !== 1) {
      if (options.skipInvalid) {
        options.onSkippedTemplateBundle?.({
          source,
          bundleRoot: bundleRoot,
          message: `Expected exactly one ${TEMPLATE_FILE_EXTENSION} file in ${skipPath}, found ${entryPaths.length}.`,
        });
        return null;
      }
      throw layoutErrorForEntryCount(bundleRoot, entryPaths);
    }
    return this.resolvedFromRoot(bundleRoot, source, entryPaths[0]);
  }

  private async tryResolveCwdTemplateBundle(id: string): Promise<ResolvedTemplateBundle | null> {
    const entryPaths = await listRootTemplateFiles(this.cwdDir);
    if (entryPaths.length !== 1) {
      return null;
    }
    const entryPath = entryPaths[0];
    if (!entryPath || basename(entryPath, TEMPLATE_FILE_EXTENSION) !== id) {
      return null;
    }
    return this.resolvedFromRoot(this.cwdDir, TemplateBundleSource.Cwd, entryPath);
  }

  private async tryResolvePersonalTemplateBundle(
    id: string,
  ): Promise<ResolvedTemplateBundle | null> {
    const direct = await this.tryResolveTemplateBundleAtRoot(
      join(this.personalTemplateBundlesDir, id),
      TemplateBundleSource.Personal,
      id,
    );
    if (direct) return direct;

    for (const bundleRoot of getDirectories(this.personalTemplateBundlesDir)) {
      if (basename(bundleRoot) === id) continue;
      const entryPaths = await listRootTemplateFiles(bundleRoot);
      if (entryPaths.length !== 1) continue;
      const entryPath = entryPaths[0];
      if (!entryPath || basename(entryPath, TEMPLATE_FILE_EXTENSION) !== id) continue;
      return this.resolvedFromRoot(bundleRoot, TemplateBundleSource.Personal, entryPath);
    }
    return null;
  }

  private async tryResolveNamespaceTemplateBundle(
    id: string,
  ): Promise<ResolvedTemplateBundle | null> {
    const [namespace, bundleId, extra] = id.split("/");
    if (!namespace || !bundleId || extra !== undefined) {
      return null;
    }
    const resolved = await this.tryResolveTemplateBundleAtRoot(
      join(this.personalTemplateBundlesDir, namespace, bundleId),
      TemplateBundleSource.Namespace,
      bundleId,
    );
    return resolved ? { ...resolved, id } : null;
  }

  private async tryResolveTemplateBundleAtRoot(
    bundleRoot: string,
    source: TemplateBundleSource,
    id: string,
  ): Promise<ResolvedTemplateBundle | null> {
    if (!existsSync(bundleRoot)) return null;
    const entryPaths = await listRootTemplateFiles(bundleRoot);
    if (entryPaths.length === 0) return null;
    if (entryPaths.length !== 1) {
      throw layoutErrorForEntryCount(bundleRoot, entryPaths);
    }
    const entryPath = entryPaths[0];
    if (!entryPath || basename(entryPath, TEMPLATE_FILE_EXTENSION) !== id) return null;
    return this.resolvedFromRoot(bundleRoot, source, entryPath);
  }

  private resolvedFromRoot(
    bundleRoot: string,
    source: TemplateBundleSource,
    entryPath: string | undefined,
  ): ResolvedTemplateBundle {
    if (!entryPath) {
      throw layoutErrorForEntryCount(bundleRoot, []);
    }
    return {
      id: basename(entryPath, TEMPLATE_FILE_EXTENSION),
      source,
      bundleRoot: resolve(bundleRoot),
      entryPath: resolve(entryPath),
    };
  }

  private async resolvePathTemplateBundle(input: string): Promise<ResolvedTemplateBundle> {
    const abs = resolve(input);
    const bundleRoot = input.endsWith(TEMPLATE_FILE_EXTENSION) ? dirname(abs) : abs;
    const entryPaths = await listRootTemplateFiles(bundleRoot);
    if (entryPaths.length !== 1) {
      throw layoutErrorForEntryCount(bundleRoot, entryPaths);
    }
    if (input.endsWith(TEMPLATE_FILE_EXTENSION) && resolve(entryPaths[0] ?? "") !== abs) {
      throw new TemplateBundleLayoutError(
        `Template bundle entry "${abs}" is not the root .miravo.yaml file.`,
        "Pass the template bundle folder or its single root .miravo.yaml file.",
        abs,
      );
    }

    const source = this.inferSource(bundleRoot);
    const resolved = this.resolvedFromRoot(bundleRoot, source, entryPaths[0]);
    if (source === TemplateBundleSource.Namespace) {
      const rel = relativeWithin(this.personalTemplateBundlesDir, bundleRoot);
      const [namespace] = rel.split(/[\\/]/);
      return { ...resolved, id: `${namespace}/${resolved.id}` };
    }
    return resolved;
  }

  private async toSummary(
    bundle: ResolvedTemplateBundle,
    includeModels: boolean,
  ): Promise<TemplateBundleSummary> {
    const template = await loadTemplate(bundle.entryPath);
    const modelNames = new Set<string>();
    if (includeModels) {
      for (const area of template.areas) {
        for (const line of area.lines) {
          for (const asset of line.assets) modelNames.add(asset.model);
        }
      }
    }
    const models = [...modelNames].sort();
    return {
      id: bundle.id,
      source: bundle.source,
      path: bundle.bundleRoot,
      description: template.description,
      models,
      modelCount: models.length,
    };
  }

  private async summarizeModelPath(input: {
    readonly bundleId: string;
    readonly source: TemplateBundleSource;
    readonly modelPath: string;
  }): Promise<ModelSummary> {
    const model = await loadAssetModel(input.modelPath);
    const fileName = basename(input.modelPath, ASSET_MODEL_FILE_EXTENSION);
    if (fileName !== model.model.name) {
      throw new TemplateBundleLayoutError(
        `Asset filename "${basename(input.modelPath)}" does not match model.name "${model.model.name}".`,
        `Rename the file to "${model.model.name}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${fileName}".`,
        input.modelPath,
      );
    }
    return this.toModelSummary(input.bundleId, input.source, input.modelPath, model);
  }

  private toModelSummary(
    bundleId: string,
    source: TemplateBundleSource,
    modelPath: string,
    model: Awaited<ReturnType<typeof loadAssetModel>>,
  ): ModelSummary {
    return {
      bundleId: bundleId,
      source,
      path: modelPath,
      name: model.model.name,
      description: model.model.description,
      memberCount: Object.keys(model.members).length,
      methodCount: Object.keys(model.methods ?? {}).length,
      faultCount: model.faults?.length ?? 0,
      hasLifecycle: model.lifecycle !== undefined && model.lifecycle.stages.length > 0,
      lifecycleStageCount: model.lifecycle?.stages.length ?? 0,
    };
  }

  private resolveSummary(summary: TemplateBundleSummary): ResolvedTemplateBundle {
    const source = summary.source;
    const bundleRoot = summary.path;
    const entryPath = join(bundleRoot, `${basename(summary.id)}${TEMPLATE_FILE_EXTENSION}`);
    return { id: summary.id, source, bundleRoot: bundleRoot, entryPath };
  }

  private inferSource(bundleRoot: string): TemplateBundleSource {
    const resolvedRoot = resolve(bundleRoot);
    if (isInside(this.builtinTemplateBundlesDir, resolvedRoot)) return TemplateBundleSource.Builtin;
    if (isInside(this.personalTemplateBundlesDir, resolvedRoot)) {
      const rel = relativeWithin(this.personalTemplateBundlesDir, resolvedRoot);
      const segments = rel.split(/[\\/]/).filter(Boolean);
      return segments.length >= 2 ? TemplateBundleSource.Namespace : TemplateBundleSource.Personal;
    }
    return TemplateBundleSource.Cwd;
  }

  private templateBundleSearchRoots(): readonly string[] {
    return [this.cwdDir, this.personalTemplateBundlesDir, this.builtinTemplateBundlesDir];
  }

  private assertUniqueSourceIds(bundles: readonly ResolvedTemplateBundle[]): void {
    const seen = new Set<string>();
    for (const bundle of bundles) {
      const key = `${bundle.source}:${bundle.id}`;
      if (seen.has(key)) {
        throw new TemplateBundleLayoutError(
          `Duplicate template bundle id "${bundle.id}" in source "${bundle.source}".`,
          "Rename one template bundle entry file so ids are unique within that source.",
        );
      }
      seen.add(key);
    }
  }
}

let builtinTemplateBundlesDir: string | undefined;
let builtinModelsDir: string | undefined;

export function registerEmbeddedContentDir(dir: string): void {
  builtinTemplateBundlesDir = join(dir, BUILTIN_TEMPLATE_BUNDLES_DIR);
  builtinModelsDir = join(dir, BUILTIN_MODELS_DIR);
}

function getDefaultBuiltinTemplateBundlesDir(): string {
  if (builtinTemplateBundlesDir) return builtinTemplateBundlesDir;
  try {
    const contentPkg = resolveContentPackageDir();
    builtinTemplateBundlesDir = join(contentPkg, BUILTIN_TEMPLATE_BUNDLES_DIR);
    return builtinTemplateBundlesDir;
  } catch {
    builtinTemplateBundlesDir = resolve(
      import.meta.dir,
      "..",
      "..",
      "..",
      "content",
      BUILTIN_TEMPLATE_BUNDLES_DIR,
    );
    return builtinTemplateBundlesDir;
  }
}

function getDefaultBuiltinModelsDir(): string {
  if (builtinModelsDir) return builtinModelsDir;
  try {
    const contentPkg = resolveContentPackageDir();
    builtinModelsDir = join(contentPkg, BUILTIN_MODELS_DIR);
    return builtinModelsDir;
  } catch {
    builtinModelsDir = resolve(import.meta.dir, "..", "..", "..", "content", BUILTIN_MODELS_DIR);
    return builtinModelsDir;
  }
}

let contentPackageDir: string | undefined;

function resolveContentPackageDir(): string {
  if (contentPackageDir) return contentPackageDir;
  const resolved = import.meta.resolve("@miravo/content");
  const filePath = resolved.startsWith("file://") ? resolved.slice(7) : resolved;
  contentPackageDir = resolve(dirname(filePath), "..");
  return contentPackageDir;
}
