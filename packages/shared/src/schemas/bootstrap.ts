import { z } from "zod";
import { AssetControlsSchema, AssetParametersSchema } from "./controls.ts";
import { MediumSchema, PortFlowSchema } from "./floor-enums.ts";
import { EngineMetricsSnapshotSchema, EngineStateSnapshotSchema } from "./protocol.ts";

const LoadedTemplateSchema = z.object({
  templateId: z.string().min(1),
  templateName: z.string().min(1),
  templatePath: z.string().min(1),
  entryHash: z.string().min(1).optional(),
  assetIds: z.array(z.string().min(1)),
  models: z.array(z.string().min(1)),
  areas: z.array(z.object({ name: z.string().min(1), lines: z.array(z.string().min(1)) })),
  /** Physical connections the template declares beyond its input bindings. */
  pipes: z.array(
    z.object({ from: z.string().min(1), to: z.string().min(1), medium: MediumSchema }),
  ),
  /**
   * Every physical connection among the template's live assets, in flow direction. `bound`: the
   * simulation reads it; `declared`: a template pipe, drawn but not simulated.
   */
  connections: z.array(
    z.object({
      from: z.string().min(1),
      to: z.string().min(1),
      medium: MediumSchema,
      kind: z.enum(["bound", "declared"]),
    }),
  ),
});

const AssetMemberSnapshotSchema = z.object({
  name: z.string().min(1),
  value: z.union([z.number(), z.string(), z.boolean()]),
  quality: z.enum(["good", "bad", "uncertain"]),
  unit: z.string().nullable(),
  kind: z.string().min(1),
  dataType: z.string().min(1),
  /** Engineering range from the model's `eu_range`. Absent when the member declares none. */
  range: z.tuple([z.number(), z.number()]).optional(),
});

/** Per-asset display data: name, current member values in model order, and input-port bindings. */
const AssetDetailSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Resolved drawing kind (template, then model, then `box`) and headline member names. */
  display: z.object({ headline: z.array(z.string().min(1)) }),
  members: z.array(AssetMemberSnapshotSchema),
  parameters: AssetParametersSchema,
  controls: AssetControlsSchema,
  inputs: z.array(
    z.object({
      port: z.string().min(1),
      asset: z.string().min(1),
      member: z.string().min(1),
      /** Physical direction; present only on physical ports. */
      flow: PortFlowSchema.optional(),
      /** Resolved medium (binding over model); always present when `flow` is. */
      medium: MediumSchema.optional(),
    }),
  ),
});

/**
 * Canonical runtime snapshot shared by:
 * - GET /api/bootstrap (authenticated response)
 * - WebSocket runtime:snapshot on connect
 * - WebSocket runtime:snapshot on resync
 */
const RuntimeSnapshotSchema = z.object({
  /** False only for anonymous, loopback-bound external-view controls. */
  controlTokenRequired: z.boolean(),
  state: EngineStateSnapshotSchema,
  metrics: EngineMetricsSnapshotSchema,
  templates: z.array(LoadedTemplateSchema),
  assetDetails: z.array(AssetDetailSnapshotSchema),
  revision: z.number().int().nonnegative(),
});

const ConsoleBootstrapResponseSchema = z.discriminatedUnion("authenticated", [
  z.object({
    authenticated: z.literal(false),
  }),
  z.object({
    authenticated: z.literal(true),
    username: z.string().min(1),
    runtime: RuntimeSnapshotSchema,
    /** Read-only WebSocket token. Present only when auth is enabled. */
    viewToken: z.string().min(1).optional(),
    /** Loopback control token for external views. Present with auth on or off. */
    controlToken: z.string().min(1),
  }),
]);

const MemberChangedSchema = z.object({
  assetId: z.string().min(1),
  memberName: z.string().min(1),
  value: z.union([z.number(), z.string(), z.boolean()]),
  quality: z.enum(["good", "bad", "uncertain"]),
  timestamp: z.number().optional(),
});

const RuntimeEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("fault:triggered"),
    assetId: z.string().min(1),
    fault: z.string().min(1),
    effects: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("fault:cleared"),
    assetId: z.string().min(1),
    fault: z.string().min(1),
  }),
  z.object({
    kind: z.literal("lifecycle:changed"),
    assetId: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
    operatingHours: z.number().nonnegative(),
  }),
  z.object({
    kind: z.literal("asset:maintenance"),
    assetId: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
    operatingHours: z.number().nonnegative(),
    reason: z.enum(["manual", "scheduled"]),
  }),
  z.object({
    kind: z.literal("asset:created"),
    id: z.string().min(1),
    assetType: z.string().min(1),
    browsePath: z.array(z.string().min(1)),
  }),
  z.object({
    kind: z.literal("asset:removed"),
    id: z.string().min(1),
  }),
  z.object({
    kind: z.enum(["template:loaded", "template:unloaded"]),
    templateId: z.string().min(1),
    assetCount: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("engine:state"),
    from: EngineMetricsSnapshotSchema.shape.core.shape.state,
    to: EngineMetricsSnapshotSchema.shape.core.shape.state,
  }),
  z.object({
    kind: z.literal("engine:error"),
    context: z.string(),
    message: z.string(),
    fix: z.string().optional(),
  }),
  z.object({
    kind: z.literal("adapter:enabled"),
    name: z.string().min(1),
    endpoint: z.string().min(1),
  }),
  z.object({
    kind: z.literal("adapter:disabled"),
    name: z.string().min(1),
  }),
]);

const RuntimeTickMetricsSchema = z.object({
  core: z.object({
    memberValueCount: EngineMetricsSnapshotSchema.shape.core.shape.memberValueCount,
    quarantinedAssetCount: EngineMetricsSnapshotSchema.shape.core.shape.quarantinedAssetCount,
    engineErrorsCount: EngineMetricsSnapshotSchema.shape.core.shape.engineErrorsCount,
    tickOverrunsCount: EngineMetricsSnapshotSchema.shape.core.shape.tickOverrunsCount,
    circuitBreakerTripsCount: EngineMetricsSnapshotSchema.shape.core.shape.circuitBreakerTripsCount,
    uptimeMs: EngineMetricsSnapshotSchema.shape.core.shape.uptimeMs,
    actualTicksPerSecond: EngineMetricsSnapshotSchema.shape.core.shape.actualTicksPerSecond,
  }),
  adapters: EngineMetricsSnapshotSchema.shape.adapters,
});

const WSMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("runtime:snapshot"),
    snapshot: RuntimeSnapshotSchema,
  }),
  z.object({
    type: z.literal("runtime:tick"),
    revision: z.number().int().nonnegative(),
    tick: z.number().int().nonnegative(),
    simulationTime: z.number().nonnegative(),
    delta: z.array(MemberChangedSchema),
    assetCount: z.number().int().nonnegative(),
    /** Station state, counts and buffer levels (same shape as EngineStateSnapshot.lines). */
    lines: EngineStateSnapshotSchema.shape.lines.unwrap(),
    timeMultiplier: z.number().positive(),
    metrics: RuntimeTickMetricsSchema,
  }),
  z.object({
    type: z.literal("runtime:event"),
    revision: z.number().int().nonnegative(),
    event: RuntimeEventSchema,
  }),
  z.object({
    type: z.literal("runtime:resync-required"),
    revision: z.number().int().nonnegative(),
    reason: z.string().min(1),
  }),
]);

export {
  ConsoleBootstrapResponseSchema,
  LoadedTemplateSchema,
  MemberChangedSchema,
  RuntimeEventSchema,
  RuntimeSnapshotSchema,
  RuntimeTickMetricsSchema,
  WSMessageSchema,
};
