import { z } from "zod";
import { LifecycleMaintenanceSchema } from "./asset-model.ts";
import { FactoryNameSchema } from "./factory.ts";
import { InputBindingsSchema, ProtocolNameSchema } from "./template.ts";

export const PERSISTED_STATE_VERSION = 4 as const;

const PersistedScalarSchema = z.union([z.number(), z.string(), z.boolean()]);
const EntryHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const PersistedAssetSchema = z.object({
  id: z.string().min(1),
  model: z.string().min(1),
  browsePath: z.array(z.string().min(1)).min(1),
  parameters: z.record(z.string(), PersistedScalarSchema),
  lifecycleStage: z.string().min(1),
  operatingHours: z.number().nonnegative(),
  activeFaults: z.array(z.string().min(1)),
  /** Absent for a standalone spawn. */
  templateId: z.string().min(1).optional(),
  protocolScope: z.array(ProtocolNameSchema).min(1).optional(),
  /**
   * Only what the template entry gave. Flow, medium defaults and the headline come from the
   * current model file when the asset is restored, so editing a model is never stale.
   */
  inputBindings: z.record(z.string(), InputBindingsSchema).optional(),
  displayName: z.string().min(1).optional(),
  /** Per-member observation effect state (drift AR value, gap counters, etc.). */
  observationState: z.record(z.string(), z.record(z.string(), z.unknown())).optional().default({}),
  /** Lifecycle position that maintenance can shift away from the operating-hours schedule. */
  lifecycleState: z
    .object({
      stageStartHours: z.number().nonnegative().optional(),
      lastMaintenanceHours: z.number().nonnegative().optional(),
      /** A template's per-asset maintenance plan, overriding the model's. */
      maintenance: LifecycleMaintenanceSchema.optional(),
    })
    .optional(),
  /** Per-fault ramp timer state (elapsed, remaining, recovery phase). */
  faultState: z
    .record(
      z.string(),
      z.object({
        remaining: z.number(),
        pendingSample: z.boolean(),
        elapsed: z.number(),
        repairElapsed: z.number().nonnegative().optional(),
        recovering: z.boolean(),
        recoveryElapsed: z.number(),
        recoverySeconds: z.number(),
        precursor: z.boolean().optional(),
        precursorElapsed: z.number().optional(),
      }),
    )
    .optional()
    .default({}),
});

export const PersistedTemplateSchema = z.object({
  templateId: z.string().min(1),
  templateName: z.string().min(1),
  templatePath: z.string().min(1),
  entryHash: EntryHashSchema,
  /** Counter value each generated-id prefix started from when the template loaded. */
  idFloors: z.record(z.string(), z.number().int().nonnegative()).default({}),
});

export const PersistedAdapterSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
  config: z.record(z.string(), z.unknown()),
  /** Key-segment paths of secrets removed from `config`; restore refuses to enable the adapter if the boot defaults lack them. */
  secretPaths: z.array(z.array(z.string())).optional(),
});

export const PersistedStateSchema = z.object({
  version: z.literal(PERSISTED_STATE_VERSION),
  savedAt: z.string().min(1),
  factoryName: FactoryNameSchema,
  models: z.array(z.string().min(1)),
  assets: z.array(PersistedAssetSchema),
  templates: z.array(PersistedTemplateSchema),
  adapters: z
    .array(PersistedAdapterSchema)
    .default([])
    .refine(
      (adapters) => new Set(adapters.map((adapter) => adapter.name)).size === adapters.length,
      {
        message:
          "Duplicate adapter names. Keep one entry per adapter name in 'adapters', or delete the state file to start fresh.",
      },
    ),
});
