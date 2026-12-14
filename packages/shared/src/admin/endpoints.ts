import { z } from "zod";
import { MAX_PORT, MIN_PORT } from "../constants.ts";
import {
  AuthStatusResponseSchema,
  ChangePasswordRequestSchema,
  ChangePasswordResponseSchema,
  LoginRequestSchema,
  LoginResponseSchema,
} from "../schemas/auth.ts";
import { ConsoleBootstrapResponseSchema, LoadedTemplateSchema } from "../schemas/bootstrap.ts";
import { CommandResultSchema, EngineCommandSchema } from "../schemas/commands.ts";
import { EngineMetricsSnapshotSchema, EngineStateSnapshotSchema } from "../schemas/protocol.ts";
import { ProtocolNameSchema } from "../schemas/template.ts";
import { ViewCommandSchema } from "../schemas/view-commands.ts";
import { ADMIN_API_PREFIX } from "./constants.ts";
import { AssetDetailSchema } from "./schemas/asset-detail.ts";
import { CatalogModelSchema } from "./schemas/catalog-model.ts";
import { CatalogTemplateDetailSchema, CatalogTemplateSchema } from "./schemas/catalog-template.ts";
import {
  DetroitPresenterCommandSchema,
  DetroitPresenterStateSchema,
} from "./schemas/detroit-presenter.ts";
import { EventLogResultSchema } from "./schemas/event-log.ts";
import {
  IntegrationApplyRequestSchema,
  IntegrationApplyResultSchema,
  IntegrationCleanupRequestSchema,
  IntegrationCleanupResultSchema,
  IntegrationOperationCancelResponseSchema,
  IntegrationOperationsPageSchema,
  IntegrationOperationsQuerySchema,
  IntegrationPlanResultSchema,
} from "./schemas/integration-operation.ts";
import {
  IntegrationConnectionTestRequestSchema,
  IntegrationConnectionTestResponseSchema,
  IntegrationTargetCreateRequestSchema,
  IntegrationTargetDeploymentsSchema,
  IntegrationTargetListResponseSchema,
  IntegrationTargetSchema,
  IntegrationTargetUpdateRequestSchema,
} from "./schemas/integration-target.ts";
import { ManifestSchema } from "./schemas/manifest.ts";
import { ModelSchemaResponseSchema } from "./schemas/model-schema.ts";

type JsonResponseDef<Res> = {
  readonly kind: "json";
  readonly schema: z.ZodType<Res>;
};

type YamlResponseDef = {
  readonly kind: "yaml";
};

type PassthroughResponseDef = {
  readonly kind: "passthrough";
};

type RouteResponseDef<Res> = JsonResponseDef<Res> | YamlResponseDef | PassthroughResponseDef;
type AdditionalSuccessResponses<Res> = Readonly<Record<number, z.ZodType<Res>>>;

interface RouteDef<Params = unknown, Query = unknown, Body = unknown, Res = unknown> {
  readonly method: "GET" | "POST" | "PUT" | "DELETE" | "OPTIONS";
  readonly path: string;
  readonly operationId: string;
  readonly auth: "required" | "none" | "view-control";
  readonly params?: z.ZodType<Params>;
  readonly query?: z.ZodType<Query>;
  readonly body?: z.ZodType<Body>;
  readonly response: RouteResponseDef<Res>;
  readonly additionalSuccessResponses?: AdditionalSuccessResponses<Res>;
  readonly description: string;
}

const HealthResponseSchema = z.object({
  status: z.enum(["ok", "fail"]),
  factoryState: EngineMetricsSnapshotSchema.shape.core.shape.state,
  tickCount: z.number().int().nonnegative(),
  sparkplugEnabled: z.boolean(),
  sparkplugConnected: z.boolean().nullable(),
  mqttEnabled: z.boolean(),
  mqttConnected: z.boolean().nullable(),
  opcuaEnabled: z.boolean(),
  opcuaConnected: z.boolean().nullable(),
  s7Enabled: z.boolean(),
  s7Connected: z.boolean().nullable(),
  modbusEnabled: z.boolean(),
  modbusConnected: z.boolean().nullable(),
  stalled: z.boolean(),
  reason: z.string().optional(),
  factoryName: z.string().min(1).optional(),
  processId: z.string().min(1).optional(),
});

const ShutdownRequestSchema = z.object({
  reason: z.string().min(1).optional(),
});

const ShutdownResponseSchema = z.object({
  status: z.literal("shutting_down"),
});

const AssetParamsSchema = z.object({
  id: z.string().min(1),
});

const ModelParamsSchema = z.object({
  name: z.string().min(1),
});

const TemplateParamsSchema = z.object({
  id: z.string().min(1),
});

const IntegrationOperationParamsSchema = z.object({
  operationId: z.string().min(1),
});

const IntegrationTargetParamsSchema = z.object({
  id: z.string().min(1),
});

const EventTypeSchema = z.enum([
  "fault:triggered",
  "fault:cleared",
  "lifecycle:changed",
  "asset:maintenance",
  "asset:created",
  "asset:removed",
  "template:loaded",
  "template:unloaded",
  "engine:state-changed",
  "engine:error",
  "integration:resource",
  "integration:operation",
]);

/** Largest page the admin events endpoint returns. */
const MAX_EVENTS_LIMIT = 1000;

const EventsQuerySchema = z.object({
  type: EventTypeSchema.optional(),
  assetId: z.string().min(1).optional(),
  limit: z.coerce.number().int().positive().max(MAX_EVENTS_LIMIT).optional(),
  cursor: z.coerce.number().int().nonnegative().optional(),
});

const ExposedPortQuerySchema = z.coerce.number().int().min(MIN_PORT).max(MAX_PORT).optional();

const CatalogExportQuerySchema = z.object({
  host: z.string().min(1),
  protocol: ProtocolNameSchema.optional(),
  /** Host-mapped ports LE should dial instead of Miravo's internal ones. */
  modbusPort: ExposedPortQuerySchema,
  opcuaPort: ExposedPortQuerySchema,
  mqttPort: ExposedPortQuerySchema,
});

const LeDtJsonSchema = z.record(z.string(), z.unknown());
const OpenApiDocumentSchema = z.record(z.string(), z.unknown());

function adminPath<const P extends `/${string}`>(path: P): `${typeof ADMIN_API_PREFIX}${P}` {
  return `${ADMIN_API_PREFIX}${path}`;
}

const AdminEndpoints = [
  {
    method: "GET",
    path: adminPath("/openapi.json"),
    operationId: "openApiDocument",
    auth: "none",
    response: { kind: "json", schema: OpenApiDocumentSchema },
    description: "Generated OpenAPI document for the Miravo admin API.",
  },
  {
    method: "GET",
    path: adminPath("/healthz"),
    operationId: "health",
    auth: "none",
    response: { kind: "json", schema: HealthResponseSchema },
    description: "Liveness probe for the Miravo admin server.",
  },
  {
    method: "GET",
    path: adminPath("/readyz"),
    operationId: "readiness",
    auth: "none",
    response: { kind: "json", schema: HealthResponseSchema },
    description: "Readiness probe for the Miravo admin server.",
  },
  {
    method: "GET",
    path: adminPath("/metrics"),
    operationId: "metrics",
    auth: "required",
    response: { kind: "json", schema: EngineMetricsSnapshotSchema },
    description: "Engine metrics snapshot.",
  },
  {
    method: "GET",
    path: adminPath("/state"),
    operationId: "state",
    auth: "required",
    response: { kind: "json", schema: EngineStateSnapshotSchema },
    description: "Engine state snapshot.",
  },
  {
    method: "GET",
    path: adminPath("/bootstrap"),
    operationId: "bootstrap",
    auth: "none",
    response: { kind: "json", schema: ConsoleBootstrapResponseSchema },
    description: "Console bootstrap payload.",
  },
  {
    method: "POST",
    path: adminPath("/commands"),
    operationId: "commands",
    auth: "required",
    body: EngineCommandSchema,
    response: { kind: "json", schema: CommandResultSchema },
    description: "Execute an engine command.",
  },
  {
    method: "GET",
    path: adminPath("/detroit/presenter"),
    operationId: "detroitPresenter",
    auth: "required",
    response: { kind: "json", schema: DetroitPresenterStateSchema },
    description:
      "Read the current Detroit simulation drill. Disabled outside an opted-in authenticated Detroit run.",
  },
  {
    method: "POST",
    path: adminPath("/detroit/presenter"),
    operationId: "detroitPresenterCommand",
    auth: "required",
    body: DetroitPresenterCommandSchema,
    response: { kind: "json", schema: DetroitPresenterStateSchema },
    description:
      "Submit a single-use simulated drill command for the current Detroit run and operator.",
  },
  {
    method: "POST",
    path: adminPath("/shutdown"),
    operationId: "shutdown",
    auth: "required",
    body: ShutdownRequestSchema,
    response: { kind: "json", schema: ShutdownResponseSchema },
    description: "Request graceful shutdown.",
  },
  {
    method: "GET",
    path: adminPath("/assets/:id"),
    operationId: "assetDetail",
    auth: "required",
    params: AssetParamsSchema,
    response: { kind: "json", schema: AssetDetailSchema },
    description: "Inspect a running asset.",
  },
  {
    method: "GET",
    path: adminPath("/models/:name"),
    operationId: "modelDetail",
    auth: "required",
    params: ModelParamsSchema,
    response: { kind: "json", schema: ModelSchemaResponseSchema },
    description: "Inspect a registered model schema.",
  },
  {
    method: "GET",
    path: adminPath("/events"),
    operationId: "events",
    auth: "required",
    query: EventsQuerySchema,
    response: { kind: "json", schema: EventLogResultSchema },
    description: "Read paginated event log entries.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/models"),
    operationId: "catalogModels",
    auth: "required",
    response: { kind: "json", schema: z.array(CatalogModelSchema) },
    description: "List catalog models.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/models/:name/le-dt.json"),
    operationId: "catalogModelLeDt",
    auth: "required",
    params: ModelParamsSchema,
    response: { kind: "json", schema: LeDtJsonSchema },
    description: "Download LE Digital Twin JSON for a catalog model.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/models/:name/yaml"),
    operationId: "catalogModelYaml",
    auth: "required",
    params: ModelParamsSchema,
    response: { kind: "yaml" },
    description: "Read raw YAML for a catalog model.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/models/:name"),
    operationId: "catalogModelDetail",
    auth: "required",
    params: ModelParamsSchema,
    response: { kind: "json", schema: ModelSchemaResponseSchema },
    description: "Read catalog model schema.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/templates/:id/le-template.json"),
    operationId: "catalogTemplateLeTemplateJson",
    auth: "required",
    params: TemplateParamsSchema,
    query: CatalogExportQuerySchema,
    response: { kind: "passthrough" },
    description: "Download LE template JSON export.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/templates/:id/le-tags.csv"),
    operationId: "catalogTemplateLeTagsCsv",
    auth: "required",
    params: TemplateParamsSchema,
    query: CatalogExportQuerySchema,
    response: { kind: "passthrough" },
    description: "Download LE tags CSV export.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/templates/:id/yaml"),
    operationId: "catalogTemplateYaml",
    auth: "required",
    params: TemplateParamsSchema,
    response: { kind: "yaml" },
    description: "Read raw YAML for a catalog template.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/templates/:id"),
    operationId: "catalogTemplateDetail",
    auth: "required",
    params: TemplateParamsSchema,
    response: { kind: "json", schema: CatalogTemplateDetailSchema },
    description: "Read catalog template detail.",
  },
  {
    method: "GET",
    path: adminPath("/catalog/templates"),
    operationId: "catalogTemplates",
    auth: "required",
    response: { kind: "json", schema: z.array(CatalogTemplateSchema) },
    description: "List catalog templates.",
  },
  {
    method: "GET",
    path: adminPath("/templates"),
    operationId: "templates",
    auth: "required",
    response: { kind: "json", schema: z.array(LoadedTemplateSchema) },
    description: "List templates loaded into the factory.",
  },
  {
    method: "GET",
    path: adminPath("/manifest"),
    operationId: "manifest",
    auth: "required",
    response: { kind: "json", schema: ManifestSchema },
    description: "Read unified protocol manifest.",
  },
  {
    method: "POST",
    path: adminPath("/auth/login"),
    operationId: "authLogin",
    auth: "none",
    body: LoginRequestSchema,
    response: { kind: "json", schema: LoginResponseSchema },
    description: "Authenticate and create an admin session.",
  },
  {
    method: "POST",
    path: adminPath("/auth/logout"),
    operationId: "authLogout",
    auth: "none",
    response: { kind: "json", schema: ChangePasswordResponseSchema },
    description: "Destroy the current admin session.",
  },
  {
    method: "PUT",
    path: adminPath("/auth/password"),
    operationId: "authPassword",
    auth: "required",
    body: ChangePasswordRequestSchema,
    response: { kind: "json", schema: ChangePasswordResponseSchema },
    description: "Change the admin password.",
  },
  {
    method: "GET",
    path: adminPath("/auth/status"),
    operationId: "authStatus",
    auth: "none",
    response: { kind: "json", schema: AuthStatusResponseSchema },
    description: "Check the current auth status.",
  },
  {
    method: "GET",
    path: adminPath("/ws"),
    operationId: "runtimeWebSocket",
    auth: "required",
    response: { kind: "passthrough" },
    description: "Upgrade to the runtime WebSocket stream.",
  },
  {
    method: "GET",
    path: adminPath("/integrations/le/operations"),
    operationId: "integrationOperations",
    auth: "required",
    query: IntegrationOperationsQuerySchema,
    response: { kind: "json", schema: IntegrationOperationsPageSchema },
    description:
      "List persisted integration operation summaries, optionally for one template or asset.",
  },
  {
    method: "GET",
    path: adminPath("/integrations/le/targets"),
    operationId: "integrationTargets",
    auth: "required",
    response: { kind: "json", schema: IntegrationTargetListResponseSchema },
    description: "List saved LE targets.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/targets"),
    operationId: "integrationTargetCreate",
    auth: "required",
    body: IntegrationTargetCreateRequestSchema,
    response: { kind: "json", schema: IntegrationTargetSchema },
    description: "Create an LE target.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/targets/test"),
    operationId: "integrationConnectionTest",
    auth: "required",
    body: IntegrationConnectionTestRequestSchema,
    response: { kind: "json", schema: IntegrationConnectionTestResponseSchema },
    description: "Test LE target connectivity.",
  },
  {
    method: "GET",
    path: adminPath("/integrations/le/targets/:id"),
    operationId: "integrationTargetDetail",
    auth: "required",
    params: IntegrationTargetParamsSchema,
    response: { kind: "json", schema: IntegrationTargetSchema },
    description: "Read one LE target.",
  },
  {
    method: "GET",
    path: adminPath("/integrations/le/targets/:id/deployments"),
    operationId: "integrationTargetDeployments",
    auth: "required",
    params: IntegrationTargetParamsSchema,
    response: { kind: "json", schema: IntegrationTargetDeploymentsSchema },
    description:
      "List the templates and standalone assets this Miravo instance has on one LE target, read from its device markers.",
  },
  {
    method: "PUT",
    path: adminPath("/integrations/le/targets/:id"),
    operationId: "integrationTargetById",
    auth: "required",
    params: IntegrationTargetParamsSchema,
    body: IntegrationTargetUpdateRequestSchema,
    response: { kind: "json", schema: IntegrationTargetSchema },
    description: "Update one LE target.",
  },
  {
    method: "DELETE",
    path: adminPath("/integrations/le/targets/:id"),
    operationId: "integrationTargetDelete",
    auth: "required",
    params: IntegrationTargetParamsSchema,
    response: { kind: "json", schema: z.object({ message: z.string().min(1) }) },
    description: "Delete one LE target.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/plan"),
    operationId: "integrationPlan",
    auth: "required",
    body: IntegrationApplyRequestSchema,
    response: { kind: "json", schema: IntegrationPlanResultSchema },
    description: "Preview applying a running template or standalone asset to an LE target.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/apply"),
    operationId: "integrationApply",
    auth: "required",
    body: IntegrationApplyRequestSchema,
    response: { kind: "json", schema: IntegrationApplyResultSchema },
    additionalSuccessResponses: { 207: IntegrationApplyResultSchema },
    description: "Apply a running template or standalone asset to an LE target.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/cleanup/plan"),
    operationId: "integrationCleanupPlan",
    auth: "required",
    body: IntegrationCleanupRequestSchema,
    response: { kind: "json", schema: IntegrationPlanResultSchema },
    description:
      "Preview removing what a template or standalone asset of this factory applied to an LE target.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/cleanup"),
    operationId: "integrationCleanup",
    auth: "required",
    body: IntegrationCleanupRequestSchema,
    response: { kind: "json", schema: IntegrationCleanupResultSchema },
    additionalSuccessResponses: { 207: IntegrationCleanupResultSchema },
    description:
      "Remove what a template or standalone asset of this factory applied to an LE target.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/operations/:operationId/cancel"),
    operationId: "integrationOperationCancel",
    auth: "required",
    params: IntegrationOperationParamsSchema,
    response: { kind: "json", schema: IntegrationOperationCancelResponseSchema },
    description: "Cancel an in-flight streaming LE operation.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/apply/stream"),
    operationId: "integrationApplyStream",
    auth: "required",
    body: IntegrationApplyRequestSchema,
    response: { kind: "passthrough" },
    description: "Stream LE apply progress over SSE.",
  },
  {
    method: "POST",
    path: adminPath("/integrations/le/cleanup/stream"),
    operationId: "integrationCleanupStream",
    auth: "required",
    body: IntegrationCleanupRequestSchema,
    response: { kind: "passthrough" },
    description: "Stream LE cleanup progress over SSE.",
  },
  {
    method: "OPTIONS",
    path: adminPath("/view/commands"),
    operationId: "viewCommandsPreflight",
    auth: "view-control",
    response: { kind: "passthrough" },
    description: "CORS preflight for external-view control commands.",
  },
  {
    method: "POST",
    path: adminPath("/view/commands"),
    operationId: "viewCommand",
    auth: "view-control",
    body: ViewCommandSchema,
    response: { kind: "json", schema: CommandResultSchema },
    description:
      "Execute one member, parameter, method or fault command from an external view. Loopback only; no token is needed with --no-auth. With auth enabled, the per-home control token is required.",
  },
] as const satisfies readonly RouteDef[];

export type { RouteDef };
export {
  AdminEndpoints,
  AssetParamsSchema,
  CatalogExportQuerySchema,
  EventsQuerySchema,
  EventTypeSchema,
  HealthResponseSchema,
  IntegrationOperationParamsSchema,
  IntegrationTargetParamsSchema,
  LeDtJsonSchema,
  MAX_EVENTS_LIMIT,
  ModelParamsSchema,
  OpenApiDocumentSchema,
  ShutdownRequestSchema,
  ShutdownResponseSchema,
  TemplateParamsSchema,
};
