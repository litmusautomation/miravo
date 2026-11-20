import { z } from "zod";
import { MAX_ASSET_COUNT } from "../constants.ts";
import { validateOptionalAssetField } from "../lib/asset-naming.ts";
import { MemberScalarValueSchema } from "./controls.ts";
import { ProtocolScopeSchema } from "./template.ts";

const MAX_TIME_MULTIPLIER = 1000;

/** Optional metadata shared by all command payloads. */
const CommandMetaSchema = z.object({
  correlationId: z.string().optional(),
});

const ConfiguredAssetFieldSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    const error = validateOptionalAssetField(value);
    if (!error) return;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: error });
  });

/** Spawn new assets from a registered model. */
export const SpawnCommandSchema = CommandMetaSchema.extend({
  type: z.literal("spawn"),
  model: z.string().min(1),
  count: z.number().int().positive().max(MAX_ASSET_COUNT),
  assetName: ConfiguredAssetFieldSchema.optional(),
  assetPrefix: ConfiguredAssetFieldSchema.optional(),
  protocolScope: ProtocolScopeSchema.optional(),
  /** Validate and return the IDs the spawn would create, without spawning or enabling adapters. */
  dryRun: z.boolean().optional(),
});

/** Remove a running asset and clean up its UNS entries. */
export const RemoveAssetCommandSchema = CommandMetaSchema.extend({
  type: z.literal("removeAsset"),
  assetId: z.string().min(1),
});

/** Override a parameter on a running asset. Takes effect on the next tick. */
export const SetParameterCommandSchema = CommandMetaSchema.extend({
  type: z.literal("setParameter"),
  assetId: z.string().min(1),
  parameter: z.string().min(1),
  value: z.number(),
});

/** Write a declared writable, unbound member. */
export const SetMemberCommandSchema = CommandMetaSchema.extend({
  type: z.literal("setMember"),
  assetId: z.string().min(1),
  member: z.string().min(1),
  value: MemberScalarValueSchema,
});

/** Trigger a named fault on an asset. */
export const TriggerFaultCommandSchema = CommandMetaSchema.extend({
  type: z.literal("triggerFault"),
  assetId: z.string().min(1),
  fault: z.string().min(1),
  /** Run the declared precursor before activation; omitted or false activates immediately. */
  gradual: z.boolean().optional(),
});

/** Clear an active fault on an asset. */
export const ClearFaultCommandSchema = CommandMetaSchema.extend({
  type: z.literal("clearFault"),
  assetId: z.string().min(1),
  fault: z.string().min(1),
});

/** Pause the factory. Tick loop stops advancing, state preserved. */
export const PauseCommandSchema = CommandMetaSchema.extend({
  type: z.literal("pause"),
});

/** Resume a paused factory. */
export const ResumeCommandSchema = CommandMetaSchema.extend({
  type: z.literal("resume"),
});

/** Change the time multiplier at runtime. Maximum 1000x. */
export const SetSpeedCommandSchema = CommandMetaSchema.extend({
  type: z.literal("setSpeed"),
  multiplier: z.number().positive().max(MAX_TIME_MULTIPLIER),
});

/** Resume ticking a quarantined asset. */
export const UnquarantineCommandSchema = CommandMetaSchema.extend({
  type: z.literal("unquarantine"),
  assetId: z.string().min(1),
});

/** Invoke a model-defined method on a running asset. */
export const InvokeMethodCommandSchema = CommandMetaSchema.extend({
  type: z.literal("invokeMethod"),
  assetId: z.string().min(1),
  method: z.string().min(1),
  arguments: z.record(z.string().min(1), MemberScalarValueSchema).optional(),
});

/** Load a template (bundle id or path) and spawn its assets. A template loads at most once. */
export const LoadTemplateCommandSchema = CommandMetaSchema.extend({
  type: z.literal("loadTemplate"),
  templatePath: z.string().min(1),
});

/** Remove all assets belonging to a loaded template. */
export const UnloadTemplateCommandSchema = CommandMetaSchema.extend({
  type: z.literal("unloadTemplate"),
  templateId: z.string().min(1),
});

/** Reset the factory: remove all assets and templates, and persist the empty factory. */
export const ResetFactoryCommandSchema = CommandMetaSchema.extend({
  type: z.literal("resetFactory"),
});

/** Enable a protocol adapter at runtime. Starts the adapter with the given (or default) config. */
export const EnableAdapterCommandSchema = CommandMetaSchema.extend({
  type: z.literal("enableAdapter"),
  adapter: z.string().min(1),
  config: z.record(z.string(), z.unknown()).optional(),
  /** Validate a configuration edit before restarting a built-in adapter. Omitted fields retain current values; null clears optional fields. */
  reconfigure: z.boolean().optional(),
});

/** Disable a running protocol adapter at runtime. Stops it and drops connections. */
export const DisableAdapterCommandSchema = CommandMetaSchema.extend({
  type: z.literal("disableAdapter"),
  adapter: z.string().min(1),
});

/**
 * Discriminated union of all engine commands, keyed on `type`.
 * Designed to serialize naturally to JSON for the admin HTTP API.
 */
export const EngineCommandSchema = z.discriminatedUnion("type", [
  SpawnCommandSchema,
  RemoveAssetCommandSchema,
  SetParameterCommandSchema,
  SetMemberCommandSchema,
  TriggerFaultCommandSchema,
  ClearFaultCommandSchema,
  PauseCommandSchema,
  ResumeCommandSchema,
  SetSpeedCommandSchema,
  UnquarantineCommandSchema,
  InvokeMethodCommandSchema,
  LoadTemplateCommandSchema,
  UnloadTemplateCommandSchema,
  ResetFactoryCommandSchema,
  EnableAdapterCommandSchema,
  DisableAdapterCommandSchema,
]);

/**
 * Uniform result returned by `engine.execute()`.
 * Success results may include a `data` payload (e.g., spawned asset IDs).
 * Failure results include an `error` string with an actionable fix message.
 */
export const CommandResultSchema = z.object({
  success: z.boolean(),
  command: z.string(),
  correlationId: z.string().optional(),
  message: z.string(),
  data: z.unknown().optional(),
  error: z.string().optional(),
});
