import { isAbsolute, join, resolve } from "node:path";
import type { ContentCatalog } from "@miravo/core";
import type { ModelSummary, TemplateBundleSource } from "@miravo/shared";
import { ASSET_MODEL_FILE_EXTENSION } from "@miravo/shared";

interface ResolvedCatalogModel {
  readonly path: string;
  readonly source: TemplateBundleSource | "file";
}

/** Discoverable models, shadowed names removed. `source` limits the listing before shadowing. */
export async function listCatalogModels(
  catalog: ContentCatalog,
  source?: TemplateBundleSource,
): Promise<readonly ModelSummary[]> {
  const models: ModelSummary[] = [...(await catalog.listBuiltinModels())];
  const bundles = await catalog.listTemplateBundles({
    skipInvalid: true,
    includeModels: false,
  });
  for (const env of bundles) {
    if (env.source === "builtin") continue;
    models.push(...(await catalog.listTemplateBundleModels(env.path)));
  }
  const sorted = models
    .filter((model) => source === undefined || model.source === source)
    .sort((a, b) => {
      const sourceDelta = sourceOrder(a.source) - sourceOrder(b.source);
      return sourceDelta === 0 ? a.name.localeCompare(b.name) : sourceDelta;
    });
  return uniqueModelsByName(sorted);
}

export async function resolveCatalogModel(
  catalog: ContentCatalog,
  nameOrPath: string,
): Promise<ResolvedCatalogModel> {
  if (isModelPathLike(nameOrPath)) {
    return { path: resolve(nameOrPath), source: "file" };
  }

  for (const env of await catalog.listTemplateBundles({
    skipInvalid: true,
    includeModels: false,
  })) {
    if (env.source === "builtin") continue;
    const candidate = join(env.path, `${nameOrPath}${ASSET_MODEL_FILE_EXTENSION}`);
    if (await Bun.file(candidate).exists()) {
      return { path: candidate, source: env.source };
    }
  }

  return { path: await catalog.resolveBuiltinModel(nameOrPath), source: "builtin" };
}

function isModelPathLike(input: string): boolean {
  return (
    isAbsolute(input) ||
    input.includes("\\") ||
    input.startsWith(".") ||
    input.endsWith(ASSET_MODEL_FILE_EXTENSION)
  );
}

function sourceOrder(source: TemplateBundleSource): number {
  switch (source) {
    case "cwd":
      return 0;
    case "personal":
      return 1;
    case "namespace":
      return 2;
    case "builtin":
      return 3;
  }
}

function uniqueModelsByName(models: readonly ModelSummary[]): readonly ModelSummary[] {
  const seen = new Set<string>();
  const result: ModelSummary[] = [];
  for (const model of models) {
    if (seen.has(model.name)) continue;
    seen.add(model.name);
    result.push(model);
  }
  return result;
}
