import "./zod-openapi.ts";
import {
  OpenAPIRegistry,
  OpenApiGeneratorV3,
  type RouteConfig,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import {
  AuthStatusResponseSchema,
  ChangePasswordRequestSchema,
  ChangePasswordResponseSchema,
  LoginRequestSchema,
  LoginResponseSchema,
} from "../schemas/auth.ts";
import {
  ConsoleBootstrapResponseSchema,
  LoadedTemplateSchema,
  RuntimeSnapshotSchema,
} from "../schemas/bootstrap.ts";
import {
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
import { EngineMetricsSnapshotSchema, EngineStateSnapshotSchema } from "../schemas/protocol.ts";
import { ViewCommandSchema } from "../schemas/view-commands.ts";
import { ADMIN_API_PREFIX, SESSION_COOKIE_NAME } from "./constants.ts";
import {
  AdminEndpoints,
  AssetParamsSchema,
  CatalogExportQuerySchema,
  EventsQuerySchema,
  EventTypeSchema,
  HealthResponseSchema,
  IntegrationOperationParamsSchema,
  IntegrationTargetParamsSchema,
  ModelParamsSchema,
  OpenApiDocumentSchema,
  type RouteDef,
  ShutdownRequestSchema,
  ShutdownResponseSchema,
  TemplateParamsSchema,
} from "./endpoints.ts";
import { ErrorCodeSchema, ErrorEnvelopeSchema } from "./errors.ts";
import {
  AssetDetailSchema,
  EuRangeSchema,
  MemberScalarValueSchema,
  MethodArgumentResponseSchema,
  MethodResponseSchema,
} from "./schemas/asset-detail.ts";
import { CatalogModelSchema } from "./schemas/catalog-model.ts";
import {
  CatalogTemplateAreaSchema,
  CatalogTemplateAssetAssignmentSchema,
  CatalogTemplateDetailSchema,
  CatalogTemplateLineSchema,
  CatalogTemplateSchema,
} from "./schemas/catalog-template.ts";
import {
  DetroitPresenterCommandSchema,
  DetroitPresenterStateSchema,
} from "./schemas/detroit-presenter.ts";
import {
  EngineRunStateSchema,
  EventLogResultSchema,
  LoggedEventSchema,
} from "./schemas/event-log.ts";
import {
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
  IntegrationStreamEventSchema,
  IntegrationStreamLogEventSchema,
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
import { ManifestProtocolSchema, ManifestSchema, ManifestTagSchema } from "./schemas/manifest.ts";
import { ModelSchemaResponseSchema } from "./schemas/model-schema.ts";

const AdminOpenApiSchemaRegistry = new OpenAPIRegistry();
let hasRegisteredSchemas = false;
type RouteRequest = NonNullable<RouteConfig["request"]>;

const EngineCommandOpenApiSchema = z
  .discriminatedUnion("type", [
    SpawnCommandSchema.openapi("SpawnCommand"),
    RemoveAssetCommandSchema.openapi("RemoveAssetCommand"),
    SetParameterCommandSchema.openapi("SetParameterCommand"),
    SetMemberCommandSchema.openapi("SetMemberCommand"),
    TriggerFaultCommandSchema.openapi("TriggerFaultCommand"),
    ClearFaultCommandSchema.openapi("ClearFaultCommand"),
    PauseCommandSchema.openapi("PauseCommand"),
    ResumeCommandSchema.openapi("ResumeCommand"),
    SetSpeedCommandSchema.openapi("SetSpeedCommand"),
    UnquarantineCommandSchema.openapi("UnquarantineCommand"),
    InvokeMethodCommandSchema.openapi("InvokeMethodCommand"),
    LoadTemplateCommandSchema.openapi("LoadTemplateCommand"),
    UnloadTemplateCommandSchema.openapi("UnloadTemplateCommand"),
    ResetFactoryCommandSchema.openapi("ResetFactoryCommand"),
    EnableAdapterCommandSchema.openapi("EnableAdapterCommand"),
    DisableAdapterCommandSchema.openapi("DisableAdapterCommand"),
  ])
  .openapi("EngineCommand");

const schemaDefinitions = [
  ["ApiError", ErrorEnvelopeSchema],
  ["AuthStatusResponse", AuthStatusResponseSchema],
  ["CatalogExportQuery", CatalogExportQuerySchema],
  ["CatalogModel", CatalogModelSchema],
  ["CatalogTemplate", CatalogTemplateSchema],
  ["CatalogTemplateArea", CatalogTemplateAreaSchema],
  ["CatalogTemplateDetail", CatalogTemplateDetailSchema],
  ["CatalogTemplateLine", CatalogTemplateLineSchema],
  ["CatalogTemplateAssetAssignment", CatalogTemplateAssetAssignmentSchema],
  ["ChangePasswordRequest", ChangePasswordRequestSchema],
  ["ChangePasswordResponse", ChangePasswordResponseSchema],
  ["CommandResult", CommandResultSchema],
  ["ConsoleBootstrapResponse", ConsoleBootstrapResponseSchema],
  ["DetroitPresenterCommand", DetroitPresenterCommandSchema],
  ["DetroitPresenterState", DetroitPresenterStateSchema],
  ["EngineCommand", EngineCommandOpenApiSchema],
  ["EngineMetricsSnapshot", EngineMetricsSnapshotSchema],
  ["EngineRunState", EngineRunStateSchema],
  ["EngineStateSnapshot", EngineStateSnapshotSchema],
  ["ErrorCode", ErrorCodeSchema],
  ["EuRange", EuRangeSchema],
  ["EventLogResult", EventLogResultSchema],
  ["EventsQuery", EventsQuerySchema],
  ["EventType", EventTypeSchema],
  ["HealthResponse", HealthResponseSchema],
  ["AssetDetail", AssetDetailSchema],
  ["AssetParams", AssetParamsSchema],
  ["LoggedEvent", LoggedEventSchema],
  ["LoginRequest", LoginRequestSchema],
  ["LoginResponse", LoginResponseSchema],
  ["Manifest", ManifestSchema],
  ["ManifestProtocol", ManifestProtocolSchema],
  ["ManifestTag", ManifestTagSchema],
  ["MemberScalarValue", MemberScalarValueSchema],
  ["MethodArgumentResponse", MethodArgumentResponseSchema],
  ["MethodResponse", MethodResponseSchema],
  ["ModelParams", ModelParamsSchema],
  ["ModelSchemaResponse", ModelSchemaResponseSchema],
  ["OpenApiDocument", OpenApiDocumentSchema],
  ["IntegrationApplyRequest", IntegrationApplyRequestSchema],
  ["IntegrationApplyResult", IntegrationApplyResultSchema],
  ["IntegrationApplyScope", IntegrationApplyScopeSchema],
  ["IntegrationCleanupRequest", IntegrationCleanupRequestSchema],
  ["IntegrationCleanupResult", IntegrationCleanupResultSchema],
  ["IntegrationConnectionTestRequest", IntegrationConnectionTestRequestSchema],
  ["IntegrationConnectionTestResponse", IntegrationConnectionTestResponseSchema],
  ["IntegrationTarget", IntegrationTargetSchema],
  ["IntegrationTargetCreateRequest", IntegrationTargetCreateRequestSchema],
  ["IntegrationTargetDeployments", IntegrationTargetDeploymentsSchema],
  ["IntegrationTargetListResponse", IntegrationTargetListResponseSchema],
  ["IntegrationTargetParams", IntegrationTargetParamsSchema],
  ["IntegrationTargetUpdateRequest", IntegrationTargetUpdateRequestSchema],
  ["IntegrationFilters", IntegrationFiltersSchema],
  ["IntegrationOperationAction", IntegrationOperationActionSchema],
  ["IntegrationOperationActionCounts", IntegrationOperationActionCountsSchema],
  ["IntegrationOperationCancelResponse", IntegrationOperationCancelResponseSchema],
  ["IntegrationOperationParams", IntegrationOperationParamsSchema],
  ["IntegrationOperationRecord", IntegrationOperationRecordSchema],
  ["IntegrationOperationResourceCounts", IntegrationOperationResourceCountsSchema],
  ["IntegrationOperationResourceType", IntegrationOperationResourceTypeSchema],
  ["IntegrationOperationStatus", IntegrationOperationStatusSchema],
  ["IntegrationOperationType", IntegrationOperationTypeSchema],
  ["IntegrationOperationsPage", IntegrationOperationsPageSchema],
  ["IntegrationOperationsQuery", IntegrationOperationsQuerySchema],
  ["IntegrationPlan", IntegrationPlanSchema],
  ["IntegrationPlanAction", IntegrationPlanActionSchema],
  ["IntegrationPlanEntry", IntegrationPlanEntrySchema],
  ["IntegrationPlanResourceType", IntegrationPlanResourceTypeSchema],
  ["IntegrationPlanResult", IntegrationPlanResultSchema],
  ["IntegrationStreamLogEvent", IntegrationStreamLogEventSchema],
  ["IntegrationStreamEvent", IntegrationStreamEventSchema],
  ["RuntimeSnapshot", RuntimeSnapshotSchema],
  ["ShutdownRequest", ShutdownRequestSchema],
  ["ShutdownResponse", ShutdownResponseSchema],
  ["TemplateParams", TemplateParamsSchema],
  ["LoadedTemplate", LoadedTemplateSchema],
  ["ViewCommand", ViewCommandSchema],
] as const;

const commandDefinitions = [
  ["SpawnCommand", SpawnCommandSchema],
  ["RemoveAssetCommand", RemoveAssetCommandSchema],
  ["SetParameterCommand", SetParameterCommandSchema],
  ["SetMemberCommand", SetMemberCommandSchema],
  ["TriggerFaultCommand", TriggerFaultCommandSchema],
  ["ClearFaultCommand", ClearFaultCommandSchema],
  ["PauseCommand", PauseCommandSchema],
  ["ResumeCommand", ResumeCommandSchema],
  ["SetSpeedCommand", SetSpeedCommandSchema],
  ["UnquarantineCommand", UnquarantineCommandSchema],
  ["InvokeMethodCommand", InvokeMethodCommandSchema],
  ["LoadTemplateCommand", LoadTemplateCommandSchema],
  ["UnloadTemplateCommand", UnloadTemplateCommandSchema],
  ["ResetFactoryCommand", ResetFactoryCommandSchema],
  ["EnableAdapterCommand", EnableAdapterCommandSchema],
  ["DisableAdapterCommand", DisableAdapterCommandSchema],
] as const;

function successStatus(endpoint: RouteDef): number {
  if (endpoint.operationId === "integrationTargetCreate") {
    return 201;
  }
  if (endpoint.operationId === "viewCommandsPreflight") {
    return 204;
  }
  return 200;
}

function successContent(endpoint: RouteDef, schemaOverride?: z.ZodType) {
  switch (endpoint.response.kind) {
    case "json":
      return {
        "application/json": {
          schema: schemaOverride ?? endpoint.response.schema,
        },
      };
    case "yaml":
      return {
        "text/yaml": {
          schema: z.string().openapi({ example: "name: value\n" }),
        },
      };
    case "passthrough":
      if (
        endpoint.operationId === "runtimeWebSocket" ||
        endpoint.operationId === "viewCommandsPreflight"
      ) {
        return undefined;
      }
      if (endpoint.path.endsWith("/stream")) {
        return {
          "text/event-stream": {
            schema: z.string().openapi({ example: "event: started\\ndata: {...}\\n\\n" }),
            "x-event-schema": {
              $ref: "#/components/schemas/IntegrationStreamEvent",
            },
          },
        };
      }
      if (endpoint.path.endsWith("/le-tags.csv")) {
        return {
          "text/csv": {
            schema: z.string().openapi({ example: "name,value\nmotor.speed,42\n" }),
          },
        };
      }
      return {
        "application/json": {
          schema: z.record(z.string(), z.unknown()),
        },
      };
  }
}

function openApiPath(path: string): string {
  return path.replaceAll(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function routeResponses(endpoint: RouteDef): RouteConfig["responses"] {
  const success = successStatus(endpoint);
  const content = successContent(endpoint);

  const responses: RouteConfig["responses"] = {
    [String(success)]:
      endpoint.operationId === "runtimeWebSocket"
        ? {
            description: endpoint.description,
          }
        : {
            description: endpoint.description,
            ...(content ? { content } : {}),
          },
  };

  if (endpoint.response.kind === "json") {
    for (const [statusCode, schema] of Object.entries(endpoint.additionalSuccessResponses ?? {})) {
      if (Number(statusCode) === success) {
        continue;
      }
      const additionalContent = successContent(endpoint, schema);
      if (!additionalContent) {
        continue;
      }
      responses[statusCode] = {
        description: endpoint.description,
        content: additionalContent,
      };
    }
  }

  if (endpoint.operationId === "health" || endpoint.operationId === "readiness") {
    responses["503"] = {
      description: "Probe failed.",
      content: {
        "application/json": {
          schema: HealthResponseSchema,
        },
      },
    };
  }

  if (endpoint.auth === "required" || endpoint.operationId === "viewCommand") {
    responses["401"] = {
      description:
        endpoint.auth === "required"
          ? "Authentication required."
          : "Missing or invalid control token.",
      content: {
        "application/json": {
          schema: ErrorEnvelopeSchema,
        },
      },
    };
  }

  responses["default"] = {
    description: "Error response.",
    content: {
      "application/json": {
        schema: ErrorEnvelopeSchema,
      },
    },
  };

  return responses;
}

function routeSecurity(endpoint: RouteDef): RouteConfig["security"] | undefined {
  const authenticated: NonNullable<RouteConfig["security"]> = [
    { AdminSessionCookie: [] },
    { AdminBasicAuth: [] },
  ];
  if (endpoint.auth === "required") {
    return authenticated;
  }
  if (endpoint.operationId === "bootstrap" || endpoint.operationId === "authStatus") {
    return [{}, ...authenticated];
  }
  if (endpoint.operationId === "viewCommand") {
    return [{}, { ViewControlToken: [] }];
  }
  return undefined;
}

function registerRoute(endpoint: RouteDef): void {
  const bodyIsRequired = endpoint.body ? !endpoint.body.safeParse({}).success : false;
  const request: RouteRequest = {};
  const security = routeSecurity(endpoint);

  if (endpoint.params) {
    request.params = endpoint.params as RouteRequest["params"];
  }
  if (endpoint.query) {
    request.query = endpoint.query as RouteRequest["query"];
  }
  if (endpoint.body) {
    request.body = {
      required: bodyIsRequired,
      content: {
        "application/json": {
          schema:
            endpoint.body === EngineCommandSchema ? EngineCommandOpenApiSchema : endpoint.body,
        },
      },
    };
  }

  AdminOpenApiSchemaRegistry.registerPath({
    method: endpoint.method.toLowerCase() as RouteConfig["method"],
    path: openApiPath(endpoint.path),
    operationId: endpoint.operationId,
    description: endpoint.description,
    ...(security ? { security } : {}),
    ...(Object.keys(request).length > 0 ? { request } : {}),
    responses: routeResponses(endpoint),
  });
}

function registerOpenApiSchemas(): OpenAPIRegistry {
  if (hasRegisteredSchemas) {
    return AdminOpenApiSchemaRegistry;
  }

  AdminOpenApiSchemaRegistry.registerComponent("securitySchemes", "AdminSessionCookie", {
    type: "apiKey",
    in: "cookie",
    name: SESSION_COOKIE_NAME,
    description: `Session cookie returned by POST ${ADMIN_API_PREFIX}/auth/login.`,
  });
  AdminOpenApiSchemaRegistry.registerComponent("securitySchemes", "AdminBasicAuth", {
    type: "http",
    scheme: "basic",
    description: "HTTP Basic Auth using admin and the current admin password.",
  });
  AdminOpenApiSchemaRegistry.registerComponent("securitySchemes", "ViewControlToken", {
    type: "http",
    scheme: "bearer",
    description:
      "Per-home external-view control token from `miravo status --json`. Required with auth enabled; omitted for loopback --no-auth runs.",
  });

  for (const [name, schema] of commandDefinitions) {
    AdminOpenApiSchemaRegistry.register(name, schema.openapi(name));
  }

  for (const [name, schema] of schemaDefinitions) {
    AdminOpenApiSchemaRegistry.register(name, schema.openapi(name));
  }

  for (const endpoint of AdminEndpoints) {
    registerRoute(endpoint);
  }

  hasRegisteredSchemas = true;
  return AdminOpenApiSchemaRegistry;
}

/**
 * Requests that are a union of mutually exclusive strict objects. zod-to-openapi emits a plain
 * Zod union as `anyOf`; the branches never overlap, so `oneOf` states the contract exactly.
 */
const EXCLUSIVE_UNION_SCHEMAS = ["IntegrationApplyRequest", "IntegrationCleanupRequest"] as const;

function generateAdminOpenApiDocument(): Record<string, unknown> {
  const registry = registerOpenApiSchemas();
  const document = new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: "3.0.3",
    info: {
      title: "Miravo Admin API",
      version: "0.6.0",
      description:
        "HTTP control plane for Miravo runtime, catalog, auth, and integration operations.",
    },
    servers: [{ url: "/" }],
  }) as unknown as Record<string, unknown>;
  const schemas = (
    document["components"] as { schemas: Record<string, { anyOf?: unknown; oneOf?: unknown }> }
  ).schemas;
  for (const name of EXCLUSIVE_UNION_SCHEMAS) {
    const schema = schemas[name];
    if (schema?.anyOf === undefined) continue;
    schemas[name] = { oneOf: schema.anyOf };
  }
  return document;
}

export { AdminOpenApiSchemaRegistry, generateAdminOpenApiDocument, registerOpenApiSchemas };
