import type {
  CommandResult,
  ConsoleBootstrapResponse,
  EventLogQuery,
  RuntimeSnapshot,
} from "@miravo/shared";
import { OpenApiDocumentSchema } from "@miravo/shared/admin";
import embeddedOpenApiDocument from "../../../../../docs/api/openapi.json" with { type: "json" };
import { checkContentType, errorResponse, parseCommandRequest } from "../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../admin-router.ts";

const EmbeddedOpenApiDocument = OpenApiDocumentSchema.parse(embeddedOpenApiDocument) as Record<
  string,
  unknown
>;

function buildRuntimeSnapshot(ctx: AdminRouteContext): RuntimeSnapshot {
  return ctx.wsHub
    ? ctx.wsHub.buildRuntimeSnapshot()
    : (JSON.parse(
        JSON.stringify({
          controlTokenRequired: !ctx.auth.anonymousMode || !ctx.controlLocalOnly,
          state: ctx.engine.getState(),
          metrics: ctx.engine.getMetrics(),
          templates: ctx.engine.getLoadedTemplates(),
          assetDetails: ctx.engine.getAssetDetails(),
          revision: 0,
        }),
      ) as RuntimeSnapshot);
}

function handleMetrics(_input: RouteInput, ctx: AdminRouteContext) {
  return ctx.engine.getMetrics();
}

function handleState(_input: RouteInput, ctx: AdminRouteContext) {
  return ctx.engine.getState();
}

async function handleBootstrap(
  _input: RouteInput,
  ctx: AdminRouteContext,
): Promise<ConsoleBootstrapResponse> {
  if (ctx.auth.anonymousMode) {
    return {
      authenticated: true,
      username: "anonymous",
      runtime: buildRuntimeSnapshot(ctx),
      controlToken: ctx.controlToken,
    };
  }

  let username = ctx.session?.username ?? ctx.basicAuthUsername;
  if (!username) {
    const basicAuth = await ctx.resolveBasicAuth();
    username = basicAuth.status === "ok" ? basicAuth.username : null;
  }
  if (!username) {
    return { authenticated: false };
  }

  return {
    authenticated: true,
    username,
    runtime: buildRuntimeSnapshot(ctx),
    ...(ctx.viewToken ? { viewToken: ctx.viewToken } : {}),
    controlToken: ctx.controlToken,
  };
}

async function handleOpenApiDocument(
  _input: RouteInput,
): Promise<Record<string, unknown> | Response> {
  if (Bun.env["MIRAVO_NO_DISK_SPEC"] !== "1") {
    const specFile = Bun.file(new URL("../../../../../docs/api/openapi.json", import.meta.url));
    try {
      if (await specFile.exists()) {
        return OpenApiDocumentSchema.parse(await specFile.json()) as Record<string, unknown>;
      }
    } catch {}
  }

  return EmbeddedOpenApiDocument;
}

async function handleCommandRequest(
  _input: RouteInput,
  ctx: AdminRouteContext,
): Promise<CommandResult | Response> {
  const contentTypeError = checkContentType(ctx.request);
  if (contentTypeError) {
    return contentTypeError;
  }

  const commandOrError = await parseCommandRequest(ctx.request);
  if (commandOrError instanceof Response) {
    return commandOrError;
  }

  return ctx.engine.execute(commandOrError);
}

function handleShutdown(input: RouteInput, ctx: AdminRouteContext) {
  if (!ctx.requestShutdown) {
    return errorResponse(
      "INTERNAL_ERROR",
      "Shutdown not available.",
      "This server does not support remote shutdown.",
      undefined,
      501,
    );
  }

  const body = (input.body ?? {}) as { reason?: string | undefined };
  const reason =
    typeof body.reason === "string" && body.reason.length > 0
      ? body.reason
      : "remote shutdown request";
  ctx.requestShutdown(reason);
  return { status: "shutting_down" };
}

function handleAssetDetail(input: RouteInput, ctx: AdminRouteContext) {
  const { id } = input.params as { id: string };
  const detail = ctx.engine.getAssetDetail(id);
  if (!detail) {
    return errorResponse("NOT_FOUND", `Asset "${id}" not found.`, "Check the asset ID.");
  }
  return detail;
}

function handleModelDetail(input: RouteInput, ctx: AdminRouteContext) {
  const { name } = input.params as { name: string };
  const schema = ctx.engine.getModelSchema(name);
  if (!schema) {
    return errorResponse("NOT_FOUND", `Model "${name}" not found.`, "Check the model name.");
  }
  return schema;
}

function handleEvents(input: RouteInput, ctx: AdminRouteContext) {
  const query = input.query as {
    type?: EventLogQuery["type"];
    assetId?: string;
    limit?: number;
    cursor?: number;
  };

  const eventLogQuery: EventLogQuery = {
    ...(query.type ? { type: query.type } : {}),
    ...(query.assetId ? { assetId: query.assetId } : {}),
    ...(typeof query.limit === "number" ? { limit: query.limit } : {}),
    ...(typeof query.cursor === "number" ? { cursor: query.cursor } : {}),
  };

  return ctx.engine.getEventLog(eventLogQuery);
}

function handleTemplates(_input: RouteInput, ctx: AdminRouteContext) {
  return ctx.engine.getLoadedTemplates();
}

function handleManifest(_input: RouteInput, ctx: AdminRouteContext) {
  return ctx.engine.getManifest();
}

export {
  handleAssetDetail,
  handleBootstrap,
  handleCommandRequest,
  handleEvents,
  handleManifest,
  handleMetrics,
  handleModelDetail,
  handleOpenApiDocument,
  handleShutdown,
  handleState,
  handleTemplates,
};
