import { z } from "zod";
import { PortNumberSchema } from "../../schemas/protocol.ts";
import { ProtocolNameSchema } from "../../schemas/template.ts";
import type {
  IntegrationApplyRequest,
  IntegrationApplyResult,
  IntegrationApplyScope,
  IntegrationCleanupRequest,
  IntegrationCleanupResult,
  IntegrationOperationActionCounts,
  IntegrationOperationRecord,
  IntegrationOperationResourceCounts,
  IntegrationOperationsPage,
  IntegrationPlan,
  IntegrationPlanAction,
  IntegrationPlanEntry,
  IntegrationPlanResult,
  IntegrationStreamAcceptedEvent,
  IntegrationStreamCancelledEvent,
  IntegrationStreamCompleteEvent,
  IntegrationStreamErrorEvent,
  IntegrationStreamEvent,
  IntegrationStreamLogEvent,
  IntegrationStreamPhaseEvent,
  IntegrationStreamResourceEvent,
  IntegrationStreamRetryingEvent,
  IntegrationStreamStartedEvent,
} from "../../types.ts";
import { IntegrationExposedPortsSchema } from "./integration-target.ts";

const IntegrationApplyScopeSchema: z.ZodType<IntegrationApplyScope> = z.enum([
  "devices",
  "models",
  "assets",
]);
const IntegrationPlanActionSchema: z.ZodType<IntegrationPlanAction> = z.enum([
  "create",
  "update",
  "replace",
  "delete",
  "noop",
  "blocked",
]);
const IntegrationPlanResourceTypeSchema = z.enum(["device", "model", "asset", "param-sync"]);
const IntegrationOperationTypeSchema = z.enum(["apply", "cleanup"]);
const IntegrationOperationStatusSchema = z.enum([
  "success",
  "partial",
  "blocked",
  "noop",
  "failed",
]);
const IntegrationOperationResourceTypeSchema = z.enum(["device", "model", "asset", "param-sync"]);
const IntegrationOperationActionSchema = z.enum(["create", "update", "replace", "delete"]);

const IntegrationFiltersSchema = z.object({
  area: z.string().min(1).optional(),
  line: z.string().min(1).optional(),
  asset: z.string().min(1).optional(),
});

const IntegrationPlanEntrySchema: z.ZodType<IntegrationPlanEntry> = z.object({
  action: IntegrationPlanActionSchema,
  resourceType: IntegrationPlanResourceTypeSchema,
  name: z.string().min(1),
  resourceId: z.string().min(1).optional(),
  protocol: ProtocolNameSchema.optional(),
  endpoint: z.string().min(1).optional(),
  detail: z.string().min(1).optional(),
  blockReason: z.string().min(1).optional(),
});

const IntegrationPlanSchema: z.ZodType<IntegrationPlan> = z.object({
  sourceMode: z.enum(["static", "managed"]),
  targetHost: z.string().min(1),
  sourceHostname: z.string().min(1).optional(),
  scope: z.array(IntegrationApplyScopeSchema),
  filters: IntegrationFiltersSchema,
  entries: z.array(IntegrationPlanEntrySchema),
});

const IntegrationPlanResultSchema: z.ZodType<IntegrationPlanResult> = z.object({
  plan: IntegrationPlanSchema,
});

const EXACTLY_ONE_SUBJECT_MESSAGE =
  "Provide exactly one of 'templateId' (a running template) or 'assetId' (a running standalone asset).";

function subjectRequestSchema<S extends z.ZodRawShape>(shape: S, message: string) {
  const error: z.core.$ZodErrorMap = (issue) => {
    // A request with both subjects fails each strict branch on the other's key; Zod
    // reports that as the branch's own unrecognized_keys issue, not as a union error.
    if (
      issue.code === "unrecognized_keys" &&
      issue.keys.some((key) => key === "templateId" || key === "assetId")
    ) {
      return message;
    }
    if (issue.code !== "invalid_union") return undefined;
    const data: unknown = issue.input;
    const record = typeof data === "object" && data !== null ? data : {};
    const hasTemplate = "templateId" in record;
    if (hasTemplate === "assetId" in record) return message;
    const branch = issue.errors[hasTemplate ? 0 : 1];
    return branch?.map((i) => i.message).join("; ") ?? message;
  };
  return z.union(
    [
      z.strictObject({ ...shape, templateId: z.string().min(1) }, { error }),
      z.strictObject({ ...shape, assetId: z.string().min(1) }, { error }),
    ],
    { error },
  );
}

const IntegrationApplyRequestSchema: z.ZodType<IntegrationApplyRequest> = subjectRequestSchema(
  {
    targetId: z.string().min(1),
    protocol: ProtocolNameSchema.optional(),
    scope: z.array(IntegrationApplyScopeSchema).optional(),
    ifUnmanaged: z.enum(["fail", "skip"]).optional(),
    exposedPorts: IntegrationExposedPortsSchema.optional(),
  },
  EXACTLY_ONE_SUBJECT_MESSAGE,
);

const IntegrationApplyResultSchema: z.ZodType<IntegrationApplyResult> = z.object({
  plan: IntegrationPlanSchema,
  applied: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  error: z.string().min(1).optional(),
});

const IntegrationCleanupInstancesSchema = z.enum(["this", "all"]);

const IntegrationCleanupRequestSchema: z.ZodType<IntegrationCleanupRequest> = subjectRequestSchema(
  {
    targetId: z.string().min(1),
    scope: z.array(IntegrationApplyScopeSchema).optional(),
    instances: IntegrationCleanupInstancesSchema.optional(),
  },
  "Provide exactly one of 'templateId' or 'assetId'.",
);

const IntegrationCleanupResultSchema: z.ZodType<IntegrationCleanupResult> = z.object({
  plan: IntegrationPlanSchema,
  deleted: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  error: z.string().min(1).optional(),
});

const IntegrationOperationActionCountsSchema: z.ZodType<IntegrationOperationActionCounts> =
  z.object({
    create: z.number().int().nonnegative(),
    update: z.number().int().nonnegative(),
    replace: z.number().int().nonnegative(),
    delete: z.number().int().nonnegative(),
    noop: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  });

const IntegrationOperationResourceCountsSchema: z.ZodType<IntegrationOperationResourceCounts> =
  z.object({
    device: IntegrationOperationActionCountsSchema,
    model: IntegrationOperationActionCountsSchema,
    asset: IntegrationOperationActionCountsSchema,
    "param-sync": IntegrationOperationActionCountsSchema,
  });

const IntegrationOperationRecordSchema: z.ZodType<IntegrationOperationRecord> = z
  .object({
    schemaVersion: z.literal(1),
    operationId: z.string().min(1),
    operationType: IntegrationOperationTypeSchema,
    status: IntegrationOperationStatusSchema,
    factoryName: z.string().min(1),
    templateId: z.string().min(1).optional(),
    assetId: z.string().min(1).optional(),
    targetId: z.string().min(1),
    targetLabel: z.string().min(1),
    hostname: z.string().min(1),
    scope: z.array(z.string().min(1)),
    instances: IntegrationCleanupInstancesSchema.optional(),
    successCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    blockedCount: z.number().int().nonnegative(),
    startedAt: z.number().int().nonnegative(),
    completedAt: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    resourceCounts: IntegrationOperationResourceCountsSchema,
    error: z.string().min(1).optional(),
  })
  .refine((record) => (record.templateId === undefined) !== (record.assetId === undefined), {
    message: "An operation record names exactly one of 'templateId' or 'assetId'.",
  });

const IntegrationOperationsPageSchema: z.ZodType<IntegrationOperationsPage> = z.object({
  operations: z.array(IntegrationOperationRecordSchema),
  total: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

const IntegrationOperationsQuerySchema = z.object({
  type: IntegrationOperationTypeSchema.optional(),
  targetId: z.string().min(1).optional(),
  templateId: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

const IntegrationOperationCancelResponseSchema = z.object({
  cancelled: z.literal(true),
});

const IntegrationStreamStartedEventSchema: z.ZodType<IntegrationStreamStartedEvent> = z.object({
  operationId: z.string().min(1),
  type: IntegrationOperationTypeSchema,
  templateId: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  targetLabel: z.string().min(1),
  totalPlanned: z.number().int().nonnegative(),
  attempt: z.number().int().positive().optional(),
  maxAttempts: z.number().int().positive().optional(),
});

const IntegrationStreamAcceptedEventSchema: z.ZodType<IntegrationStreamAcceptedEvent> = z.object({
  operationId: z.string().min(1),
  type: IntegrationOperationTypeSchema,
  targetId: z.string().min(1).optional(),
  templateId: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
});

const IntegrationStreamPhaseEventSchema: z.ZodType<IntegrationStreamPhaseEvent> = z.object({
  operationId: z.string().min(1),
  phase: IntegrationPlanResourceTypeSchema,
  total: z.number().int().nonnegative(),
});

const IntegrationStreamResourceEventSchema: z.ZodType<IntegrationStreamResourceEvent> = z.object({
  operationId: z.string().min(1),
  phase: IntegrationPlanResourceTypeSchema,
  name: z.string().min(1),
  action: IntegrationPlanActionSchema,
  status: z.enum(["success", "failed"]),
  error: z.string().min(1).optional(),
  index: z.number().int().positive(),
  of: z.number().int().positive(),
});

const IntegrationStreamTerminalEventSchema = z.object({
  operationId: z.string().min(1),
  applied: z.number().int().nonnegative().optional(),
  deleted: z.number().int().nonnegative().optional(),
  failed: z.number().int().nonnegative(),
  duration: z.number().int().nonnegative(),
  plan: IntegrationPlanSchema,
});

const IntegrationStreamCompleteEventSchema: z.ZodType<IntegrationStreamCompleteEvent> =
  IntegrationStreamTerminalEventSchema;
const IntegrationStreamCancelledEventSchema: z.ZodType<IntegrationStreamCancelledEvent> =
  IntegrationStreamTerminalEventSchema;

const IntegrationStreamRetryingEventSchema: z.ZodType<IntegrationStreamRetryingEvent> = z.object({
  operationId: z.string().min(1),
  attempt: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
  delayMs: z.number().int().nonnegative(),
  error: z.string().min(1),
});

const IntegrationStreamErrorEventSchema: z.ZodType<IntegrationStreamErrorEvent> = z.object({
  message: z.string().min(1),
});

const IntegrationStreamLogEventSchema: z.ZodType<IntegrationStreamLogEvent> = z.object({
  level: z.enum(["info", "warn", "error"]),
  message: z.string().min(1),
  protocol: ProtocolNameSchema.optional(),
  port: PortNumberSchema.optional(),
  templatePort: PortNumberSchema.optional(),
});

const IntegrationStreamEventSchema: z.ZodType<IntegrationStreamEvent> = z.discriminatedUnion(
  "event",
  [
    z.object({
      event: z.literal("log"),
      data: IntegrationStreamLogEventSchema,
    }),
    z.object({
      event: z.literal("started"),
      data: IntegrationStreamStartedEventSchema,
    }),
    z.object({
      event: z.literal("accepted"),
      data: IntegrationStreamAcceptedEventSchema,
    }),
    z.object({
      event: z.literal("phase"),
      data: IntegrationStreamPhaseEventSchema,
    }),
    z.object({
      event: z.literal("resource"),
      data: IntegrationStreamResourceEventSchema,
    }),
    z.object({
      event: z.literal("complete"),
      data: IntegrationStreamCompleteEventSchema,
    }),
    z.object({
      event: z.literal("cancelled"),
      data: IntegrationStreamCancelledEventSchema,
    }),
    z.object({
      event: z.literal("retrying"),
      data: IntegrationStreamRetryingEventSchema,
    }),
    z.object({
      event: z.literal("error"),
      data: IntegrationStreamErrorEventSchema,
    }),
  ],
);

export {
  IntegrationApplyRequestSchema,
  IntegrationApplyResultSchema,
  IntegrationApplyScopeSchema,
  IntegrationCleanupRequestSchema,
  IntegrationCleanupResultSchema,
  IntegrationFiltersSchema,
  IntegrationOperationActionCountsSchema,
  IntegrationOperationActionSchema,
  IntegrationOperationCancelResponseSchema,
  IntegrationOperationRecordSchema,
  IntegrationOperationResourceCountsSchema,
  IntegrationOperationResourceTypeSchema,
  IntegrationOperationStatusSchema,
  IntegrationOperationsPageSchema,
  IntegrationOperationsQuerySchema,
  IntegrationOperationTypeSchema,
  IntegrationPlanActionSchema,
  IntegrationPlanEntrySchema,
  IntegrationPlanResourceTypeSchema,
  IntegrationPlanResultSchema,
  IntegrationPlanSchema,
  IntegrationStreamAcceptedEventSchema,
  IntegrationStreamCancelledEventSchema,
  IntegrationStreamCompleteEventSchema,
  IntegrationStreamErrorEventSchema,
  IntegrationStreamEventSchema,
  IntegrationStreamLogEventSchema,
  IntegrationStreamPhaseEventSchema,
  IntegrationStreamResourceEventSchema,
  IntegrationStreamRetryingEventSchema,
  IntegrationStreamStartedEventSchema,
};
