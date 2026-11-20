import { z } from "zod";

/**
 * An asset model file found during discovery.
 * Contains the path on disk and basic metadata extracted from the YAML.
 */
export const DiscoveredModelSchema = z.object({
  /** Absolute path to the .asset.yaml file. */
  path: z.string().min(1),
  /** Model name from the YAML `name` field. */
  name: z.string().min(1),
  /** Optional description from the YAML `description` field. */
  description: z.string().optional(),
  /** Number of members defined in the model. */
  memberCount: z.number().int().nonnegative(),
  /** Number of methods defined in the model. */
  methodCount: z.number().int().nonnegative(),
  /** Number of faults defined in the model. */
  faultCount: z.number().int().nonnegative(),
  /** Whether the model defines a lifecycle section. */
  hasLifecycle: z.boolean(),
  /** Number of lifecycle stages (0 if no lifecycle). */
  lifecycleStageCount: z.number().int().nonnegative(),
});

/**
 * A Miravo template file found during discovery.
 * Contains the path on disk and basic metadata extracted from the YAML.
 */
export const DiscoveredTemplateSchema = z.object({
  /** Absolute path to the .miravo.yaml file. */
  path: z.string().min(1),
  /** User-friendly stable identifier (derived from template filename). */
  id: z.string().min(1),
  /** Template name from the YAML `name` field. */
  name: z.string().min(1),
  /** Optional description from the YAML `description` field. */
  description: z.string().optional(),
  /** Number of areas defined in the template. */
  areaCount: z.number().int().nonnegative(),
  /** Total number of asset assignments across all areas and lines. */
  assetAssignmentCount: z.number().int().nonnegative(),
  /** Number of distinct model names referenced across all asset assignments. */
  uniqueModelCount: z.number().int().nonnegative(),
  /** Distinct model names referenced across all asset assignments. */
  modelNames: z.array(z.string().min(1)),
  /** Sum of all asset assignment counts. */
  totalAssetCount: z.number().int().nonnegative(),
});

/** Severity of a validation issue. */
export const ValidationSeveritySchema = z.enum(["error", "warning"]);

/**
 * A single validation issue found when cross-checking a Miravo template against
 * available asset models. Includes an actionable fix message.
 */
export const ValidationIssueSchema = z.object({
  severity: ValidationSeveritySchema,
  message: z.string(),
  fix: z.string(),
  /** File the issue is in, when it is not the template itself. */
  file: z.string().optional(),
  /** 1-based line of the offending node in `file`. */
  line: z.number().int().positive().optional(),
});

/**
 * Result of validating a Miravo template against its referenced asset models.
 * An invalid result has at least one error-severity issue.
 */
export const ValidationResultSchema = z.object({
  valid: z.boolean(),
  templatePath: z.string(),
  issues: z.array(ValidationIssueSchema),
});
