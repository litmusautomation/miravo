import "./zod-openapi.ts";

export {
  AuthStatusResponseSchema,
  ChangePasswordRequestSchema,
  ChangePasswordResponseSchema,
  LoginRequestSchema,
  LoginResponseSchema,
} from "../schemas/auth.ts";
export {
  ConsoleBootstrapResponseSchema,
  LoadedTemplateSchema,
  RuntimeSnapshotSchema,
} from "../schemas/bootstrap.ts";
export {
  ClearFaultCommandSchema,
  CommandResultSchema,
  DisableAdapterCommandSchema,
  EnableAdapterCommandSchema,
  EngineCommandSchema,
  InvokeMethodCommandSchema,
  LoadTemplateCommandSchema,
  PauseCommandSchema,
  RemoveAssetCommandSchema,
  ResetFactoryCommandSchema,
  ResumeCommandSchema,
  SetMemberCommandSchema,
  SetParameterCommandSchema,
  SetSpeedCommandSchema,
  SpawnCommandSchema,
  TriggerFaultCommandSchema,
  UnloadTemplateCommandSchema,
  UnquarantineCommandSchema,
} from "../schemas/commands.ts";
export { EngineMetricsSnapshotSchema, EngineStateSnapshotSchema } from "../schemas/protocol.ts";
export type { ViewCommand } from "../schemas/view-commands.ts";
export { ViewCommandSchema } from "../schemas/view-commands.ts";
export {
  ADMIN_API_PREFIX,
  ADMIN_USERNAME,
  DEFAULT_ADMIN_PASSWORD,
  SESSION_COOKIE_NAME,
} from "./constants.ts";
export type { RouteDef } from "./endpoints.ts";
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
} from "./endpoints.ts";
export type { ErrorCode } from "./errors.ts";
export {
  ApiError,
  ErrorCodeSchema,
  ErrorEnvelopeSchema,
  errorCodeToHttpStatus,
  HTTP_STATUS_BY_ERROR_CODE,
} from "./errors.ts";

export {
  AdminOpenApiSchemaRegistry,
  generateAdminOpenApiDocument,
  registerOpenApiSchemas,
} from "./openapi-registry.ts";
export {
  AssetDetailSchema,
  EuRangeSchema,
  MemberScalarValueSchema,
  MethodArgumentResponseSchema,
  MethodResponseSchema,
} from "./schemas/asset-detail.ts";
export { CatalogModelSchema } from "./schemas/catalog-model.ts";
export {
  CatalogTemplateAreaSchema,
  CatalogTemplateAssetAssignmentSchema,
  CatalogTemplateDetailSchema,
  CatalogTemplateLineSchema,
  CatalogTemplateSchema,
} from "./schemas/catalog-template.ts";
export {
  type DetroitPresenterCommand,
  DetroitPresenterCommandSchema,
  type DetroitPresenterState,
  DetroitPresenterStateSchema,
} from "./schemas/detroit-presenter.ts";
export {
  EngineRunStateSchema,
  EventLogResultSchema,
  LoggedEventSchema,
} from "./schemas/event-log.ts";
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
} from "./schemas/integration-operation.ts";
export {
  IntegrationConnectionTestRequestSchema,
  IntegrationConnectionTestResponseSchema,
  IntegrationExposedPortsSchema,
  IntegrationTargetCreateRequestSchema,
  IntegrationTargetDeploymentsSchema,
  IntegrationTargetListResponseSchema,
  IntegrationTargetSchema,
  IntegrationTargetUpdateRequestSchema,
} from "./schemas/integration-target.ts";
export { ManifestProtocolSchema, ManifestSchema, ManifestTagSchema } from "./schemas/manifest.ts";
export { ModelSchemaResponseSchema } from "./schemas/model-schema.ts";
