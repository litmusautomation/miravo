import { stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { ContentCatalog, discoverTemplates } from "@miravo/core";
import type { DiscoveredTemplate, TemplateBundleSource } from "@miravo/shared";
import { MiravoError, TEMPLATE_FILE_EXTENSION } from "@miravo/shared";

export interface CatalogTemplateWithSource extends DiscoveredTemplate {
  readonly source: { readonly kind: TemplateBundleSource; readonly path: string };
}

interface ResolvedTemplateReference {
  readonly path: string;
  readonly templateId?: string | undefined;
}

/**
 * Create a ContentCatalog with default settings.
 * Shared across all CLI commands to ensure consistent resolution.
 */
export function createCatalog(): ContentCatalog {
  return new ContentCatalog();
}

export function isTemplatePathLike(idNameOrPath: string): boolean {
  return (
    isAbsolute(idNameOrPath) ||
    idNameOrPath.includes("\\") ||
    idNameOrPath.startsWith(".") ||
    idNameOrPath.endsWith(TEMPLATE_FILE_EXTENSION)
  );
}

/**
 * Return local (non-builtin) templates from the catalog: cwd + ~/.miravo/templates.
 */
export async function discoverPreferredLocalTemplates(
  catalog: ContentCatalog,
): Promise<readonly CatalogTemplateWithSource[]> {
  const all = await listCatalogTemplates(catalog);
  return all.filter((t) => t.source.kind !== "builtin");
}

export async function listCatalogTemplates(
  catalog: ContentCatalog,
): Promise<readonly CatalogTemplateWithSource[]> {
  const result: CatalogTemplateWithSource[] = [];
  for (const bundle of await catalog.listTemplateBundles({
    includeModels: false,
    skipInvalid: true,
  })) {
    const discovered = await discoverTemplates(bundle.path);
    const template = discovered.find((item) => item.id === bundle.id.split("/").at(-1));
    if (!template) continue;
    result.push({
      ...template,
      id: bundle.id,
      source: { kind: bundle.source, path: bundle.path },
    });
  }
  return result;
}

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isDirectory() ?? false;
}

export async function resolveTemplateIdentifier(
  idNameOrPath: string,
  catalog: ContentCatalog,
): Promise<string> {
  return (await resolveTemplateReference(idNameOrPath, catalog)).path;
}

export async function resolveTemplateReference(
  idNameOrPath: string,
  catalog: ContentCatalog,
): Promise<ResolvedTemplateReference> {
  const resolvedPath = resolve(idNameOrPath);
  const fileExists = await Bun.file(resolvedPath).exists();
  // Bun.file().exists() is false for directories. A bare id that happens to match a folder
  // still resolves through the catalog; only explicit paths treat folders as bundles.
  const pathExists =
    fileExists || (isTemplatePathLike(idNameOrPath) && (await isDirectory(resolvedPath)));

  if (!isTemplatePathLike(idNameOrPath) && !pathExists) {
    const bundle = await catalog.resolveTemplateBundle(idNameOrPath);
    return { path: bundle.entryPath, templateId: bundle.id };
  }

  if (!pathExists) {
    throw new MiravoError(
      `Template file not found: "${resolvedPath}"`,
      "Check the file path and ensure it exists. Use 'miravo templates list' to discover available template IDs and names.",
    );
  }

  const fileStat = await stat(resolvedPath);
  if (fileStat.isDirectory()) {
    const matchedTemplateBundle = await findCatalogTemplateBundleByPath(catalog, resolvedPath);
    if (matchedTemplateBundle) {
      return { path: matchedTemplateBundle.entryPath, templateId: matchedTemplateBundle.id };
    }
    const bundle = await catalog.resolveTemplateBundle(resolvedPath);
    return { path: bundle.entryPath };
  }

  const matchedTemplateBundle = await findCatalogTemplateBundleByPath(catalog, resolvedPath);
  if (matchedTemplateBundle) {
    return { path: matchedTemplateBundle.entryPath, templateId: matchedTemplateBundle.id };
  }

  return { path: resolvedPath };
}

async function findCatalogTemplateBundleByPath(
  catalog: ContentCatalog,
  resolvedPath: string,
): Promise<{ readonly id: string; readonly entryPath: string } | undefined> {
  for (const bundle of await catalog.listTemplateBundles({
    includeModels: false,
    skipInvalid: true,
  })) {
    const entryPath = join(bundle.path, `${basename(bundle.id)}${TEMPLATE_FILE_EXTENSION}`);
    if (resolve(entryPath) === resolvedPath || resolve(bundle.path) === resolvedPath) {
      return { id: bundle.id, entryPath: resolve(entryPath) };
    }
  }
  return undefined;
}
