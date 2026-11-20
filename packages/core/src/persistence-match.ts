import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import type { LoadedTemplate, PersistedTemplate } from "@miravo/shared";

function canonicalizePath(input: string): string {
  const resolved = resolvePath(input);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/** SHA-256 hex digest of a template entry file body. */
export async function hashEntryFile(path: string): Promise<string> {
  const body = await readFile(path, "utf-8");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The loaded template whose entry file is `path`, whatever id it was registered under. */
export function findLoadedByPath(
  loaded: ReadonlyMap<string, LoadedTemplate>,
  path: string,
): LoadedTemplate | undefined {
  const target = canonicalizePath(path);
  for (const template of loaded.values()) {
    if (canonicalizePath(template.templatePath) === target) return template;
  }
  return undefined;
}

type TemplateMatch = "unchanged" | "changed" | "not-found";

interface TemplateMatchResult {
  readonly saved: PersistedTemplate;
  readonly match: TemplateMatch;
}

/**
 * Decide, per saved template, whether its state can be restored. `loaded` holds templates a boot
 * `-t` already loaded; one with the saved id must come from the same file to count as unchanged.
 */
export async function matchSavedTemplates(
  saved: readonly PersistedTemplate[],
  loaded: ReadonlyMap<string, LoadedTemplate>,
): Promise<readonly TemplateMatchResult[]> {
  const results: TemplateMatchResult[] = [];
  for (const template of saved) {
    results.push({
      saved: template,
      match: await matchOne(template, loaded.get(template.templateId)),
    });
  }
  return results;
}

async function matchOne(
  saved: PersistedTemplate,
  loaded: LoadedTemplate | undefined,
): Promise<TemplateMatch> {
  if (!(await Bun.file(saved.templatePath).exists())) return "not-found";
  const currentHash = await hashEntryFile(saved.templatePath).catch(() => undefined);
  if (currentHash !== saved.entryHash) return "changed";
  if (loaded && canonicalizePath(loaded.templatePath) !== canonicalizePath(saved.templatePath)) {
    return "changed";
  }
  return "unchanged";
}
