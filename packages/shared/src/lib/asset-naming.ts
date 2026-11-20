import { MAX_ASSET_ID_INPUT_LENGTH } from "../constants.ts";
import { MiravoError } from "../errors.ts";

const ASSET_NAME_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;

/**
 * Extract a short prefix from a model name for use in generated asset IDs.
 * Takes the last segment after splitting on hyphens/underscores.
 */
export function deriveAssetPrefix(modelName: string): string {
  const parts = modelName.split(/[-_]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? modelName;
}

export function deriveFallbackAssetPrefix(modelName: string): string {
  return modelName
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}

export function resolveAutoAssetPrefix(
  modelName: string,
  prefixOwners: Map<string, string>,
): string {
  const derivedPrefix = deriveAssetPrefix(modelName);
  const derivedOwner = prefixOwners.get(derivedPrefix);
  if (derivedOwner === undefined || derivedOwner === modelName) {
    prefixOwners.set(derivedPrefix, modelName);
    return derivedPrefix;
  }

  const fallbackPrefix = deriveFallbackAssetPrefix(modelName);
  const fallbackOwner = prefixOwners.get(fallbackPrefix);
  if (fallbackOwner === undefined || fallbackOwner === modelName) {
    prefixOwners.set(fallbackPrefix, modelName);
    return fallbackPrefix;
  }

  throw new MiravoError(
    `Asset ID prefix "${derivedPrefix}" is already reserved by model "${derivedOwner}".`,
    `Miravo also tried fallback prefix "${fallbackPrefix}", but that is reserved by model "${fallbackOwner}". Pass assetPrefix or assetName to spawn "${modelName}" with a different ID.`,
  );
}

export function formatGeneratedAssetCounter(counter: number): string {
  return String(counter).padStart(3, "0");
}

export function buildGeneratedAssetName(prefix: string, counter: number): string {
  return `${prefix}-${formatGeneratedAssetCounter(counter)}`;
}

/**
 * Template identity: the bundle id when the template is a bundle (catalog or local), otherwise the
 * slug of the template `name`. Runtime load, boot and the LE static planner all derive it here so
 * generated asset ids agree everywhere.
 */
export function templateIdFor(input: {
  readonly bundleId?: string | undefined;
  readonly templateName: string;
}): string {
  const fromBundle = input.bundleId === undefined ? "" : sanitizeTemplateId(input.bundleId);
  const id = fromBundle || slugifyTemplateName(input.templateName);
  if (id.length === 0) {
    throw new MiravoError(
      `Cannot derive a template id from the name "${input.templateName}".`,
      "Give the template a name with letters or digits, or keep it in a bundle folder.",
    );
  }
  return id;
}

function sanitizeTemplateId(value: string): string {
  return value
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function slugifyTemplateName(value: string): string {
  return sanitizeTemplateId(value.toLowerCase());
}

/**
 * Refusal for loading a template whose id is already loaded. When the two entry paths differ the
 * ids collide after normalization (`acme/line-a` and `acme-line-a` both become `acme-line-a`).
 */
export function templateAlreadyLoadedError(
  templateId: string,
  paths?: { readonly loaded: string; readonly requested: string },
): MiravoError {
  if (paths && paths.loaded !== paths.requested) {
    return new MiravoError(
      `Template '${templateId}' is already loaded from '${paths.loaded}', and '${paths.requested}' resolves to the same id. Template ids collide after normalization (anything outside letters, digits, '-' and '_' becomes '-').`,
      `Rename one bundle folder or .miravo.yaml file, or change the template 'name', so the ids differ. Or unload '${templateId}' first.`,
    );
  }
  return new MiravoError(
    `Template '${templateId}' is already loaded. Unload it, or give your bundle a different id.`,
    `Unload '${templateId}' first, or rename the bundle's .miravo.yaml file so its id differs.`,
  );
}

/** Generated asset id prefix for a model inside a template: `<templateId>-<modelSeg>`. */
export function buildTemplateAssetPrefix(templateId: string, modelName: string): string {
  return `${templateId}-${deriveAssetPrefix(modelName)}`;
}

export function buildTemplateAssetId(
  templateId: string,
  modelName: string,
  counter: number,
): string {
  return buildGeneratedAssetName(buildTemplateAssetPrefix(templateId, modelName), counter);
}

export function parseGeneratedAssetName(
  value: string,
): { readonly prefix: string; readonly counter: number } | null {
  const match = /^(.+)-(\d+)$/.exec(value);
  if (!match) return null;
  const prefix = match[1];
  const rawCounter = match[2];
  if (!prefix || !rawCounter) return null;
  const counter = Number(rawCounter);
  if (!Number.isSafeInteger(counter) || counter < 1) return null;
  return { prefix, counter };
}

export function normalizeAssetPrefix(prefix: string, assetName: string): string {
  const trimmedPrefix = prefix.trim();
  const trimmedName = assetName.trim();
  if (trimmedPrefix.length === 0) return trimmedName;
  if (trimmedName === trimmedPrefix || trimmedName.startsWith(`${trimmedPrefix}-`)) {
    return trimmedName;
  }
  return `${trimmedPrefix}-${trimmedName}`;
}

export function normalizeTemplateNamePrefix(value: string): string {
  return value.replace(/[\\/]+/g, "-");
}

export function validateAssetNameInput(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "Name is required.";

  const segments = trimmed.split("-");
  if (segments.some((segment) => segment.length === 0)) {
    return "Use hyphen-delimited segments without empty parts.";
  }

  for (const segment of segments) {
    if (!ASSET_NAME_SEGMENT_REGEX.test(segment)) {
      return "Use only letters, numbers, underscores, and hyphens.";
    }
  }

  return null;
}

export function validateOptionalAssetField(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_ASSET_ID_INPUT_LENGTH) {
    return `Use at most ${MAX_ASSET_ID_INPUT_LENGTH} characters.`;
  }
  return validateAssetNameInput(raw);
}
