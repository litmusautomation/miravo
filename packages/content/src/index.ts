import { join, resolve } from "node:path";

/** Root directory of the @miravo/content package. */
export const CONTENT_DIR = resolve(import.meta.dir, "..");

/** Directory containing built-in template bundle folders. */
export const BUILTIN_TEMPLATE_BUNDLES_DIR = join(CONTENT_DIR, "templates");

/** Directory containing shared built-in asset models. */
export const BUILTIN_MODELS_DIR = join(CONTENT_DIR, "models");

export const TEMPLATE_BUNDLES_DIR = BUILTIN_TEMPLATE_BUNDLES_DIR;
export const MODELS_DIR = BUILTIN_MODELS_DIR;
