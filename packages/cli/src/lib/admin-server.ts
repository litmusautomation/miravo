import { Buffer } from "node:buffer";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AssetDetail,
  ContentCatalog,
  EngineCoreMetrics,
  EngineStateSnapshot,
  EventLogQuery,
  LoadedTemplate,
  ModelSchema,
} from "@miravo/core";
import type {
  AssetDetailSnapshot,
  AvailableAdapter,
  CatalogModel,
  CatalogTemplate,
  CatalogTemplateDetail,
  CommandResult,
  EngineCommand,
  IntegrationExposedPorts,
  Manifest,
  ProtocolName,
} from "@miravo/shared";
import { ADMIN_API_PREFIX, ADMIN_USERNAME, AdminEndpoints } from "@miravo/shared/admin";
import {
  authFailureKey,
  clearAuthFailures,
  handleAuthStatus,
  handleLogin,
  handleLogout,
  handlePasswordChange,
  isAuthRateLimited,
  recordAuthFailure,
} from "./admin-handlers/auth.ts";
import {
  handleCatalogModelDetail,
  handleCatalogModelLeDt,
  handleCatalogModels,
  handleCatalogModelYaml,
  handleCatalogTemplateDetail,
  handleCatalogTemplateExport,
  handleCatalogTemplates,
  handleCatalogTemplateYaml,
} from "./admin-handlers/catalog.ts";
import { handleDetroitPresenter } from "./admin-handlers/detroit-presenter.ts";
import {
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
} from "./admin-handlers/engine.ts";
import { handleHealth, handleReady } from "./admin-handlers/health.ts";
import {
  handleIntegrationApplyRoute,
  handleIntegrationApplyStreamRoute,
  handleIntegrationCancelOperation,
  handleIntegrationCleanupPlanRoute,
  handleIntegrationCleanupRoute,
  handleIntegrationCleanupStreamRoute,
  handleIntegrationConnectionTest,
  handleIntegrationOperations,
  handleIntegrationPlanRoute,
  handleIntegrationTargetCreate,
  handleIntegrationTargetDelete,
  handleIntegrationTargetDeployments,
  handleIntegrationTargetDetail,
  handleIntegrationTargetList,
  handleIntegrationTargetUpdate,
} from "./admin-handlers/integrations/index.ts";
import { handleViewCommand, handleViewPreflight } from "./admin-handlers/view.ts";
import { handleWebSocketUpgrade } from "./admin-handlers/ws.ts";
import { errorResponse } from "./admin-responses.ts";
import {
  type AdminRouteContext,
  type BasicAuthResult,
  dispatch,
  type RouteEntry,
  type RouteHandler,
} from "./admin-router.ts";
import { resolveControlToken } from "./control-token.ts";
import type { SessionStore } from "./session-store.ts";
import { extractSessionId } from "./session-store.ts";
import { isLoopbackHost } from "./view-control.ts";
import type { WSClientData } from "./ws-hub.ts";
import { WSHub } from "./ws-hub.ts";

interface AdminEngine {
  getMetrics(): {
    readonly core: EngineCoreMetrics;
    readonly adapters: ReadonlyArray<{
      readonly name: string;
      readonly metrics: { readonly connected: boolean };
    }>;
  };
  getAvailableAdapters(): readonly AvailableAdapter[];
  getState(): EngineStateSnapshot;
  execute(command: EngineCommand): Promise<CommandResult>;
  getAssetDetail(id: string): AssetDetail | undefined;
  getModelSchema(name: string): ModelSchema | undefined;
  getEventLog(query?: EventLogQuery): import("@miravo/shared").EventLogResult;
  getLoadedTemplates(): readonly LoadedTemplate[];
  getAssetDetails(): AssetDetailSnapshot[];
  getLines(): NonNullable<EngineStateSnapshot["lines"]>;
  getTimeMultiplier(): number;
  getManifest(): Manifest;
}

interface AdminServerNetworkOptions {
  readonly host: string;
  readonly port: number;
  readonly tickIntervalMs: number;
}

interface AdminServerProtocolOptions {
  readonly getLastTickProgressAt: () => number;
}

interface AdminServerWSOptions {
  readonly bus: import("@miravo/core").EventBus;
}

interface AdminServerAuth {
  readonly verifyPassword: (password: string) => Promise<boolean>;
  readonly isDefaultPassword: boolean;
  readonly sessionStore: SessionStore;
  readonly changePassword: (oldPassword: string, newPassword: string) => Promise<void>;
  readonly anonymousMode?: boolean;
}

interface AdminServerOptions {
  readonly engine: AdminEngine;
  readonly presenter?: AdminRouteContext["presenter"];
  readonly network: AdminServerNetworkOptions;
  readonly protocols: AdminServerProtocolOptions;
  readonly ws?: AdminServerWSOptions | undefined;
  readonly auth: AdminServerAuth;
  readonly eventLog?: import("@miravo/core").EventLog | undefined;
  readonly consoleDir?: string | undefined;
  readonly getCatalog?:
    | (() => readonly CatalogTemplate[] | Promise<readonly CatalogTemplate[]>)
    | undefined;
  readonly getContentCatalog?: (() => ContentCatalog) | undefined;
  readonly getCatalogModels?: (() => Promise<readonly CatalogModel[]>) | undefined;
  readonly getCatalogModelSchema?: ((name: string) => Promise<ModelSchema | null>) | undefined;
  readonly getModelYaml?: ((name: string) => Promise<string | null>) | undefined;
  readonly getLeDtJson?: ((name: string) => Promise<string | null>) | undefined;
  readonly getTemplateDetail?: ((id: string) => Promise<CatalogTemplateDetail | null>) | undefined;
  readonly getLeExport?:
    | ((
        id: string,
        opts: {
          host: string;
          protocol: ProtocolName | undefined;
          exposedPorts: IntegrationExposedPorts;
        },
      ) => Promise<{
        templateJson: string;
        tagsCSV: string;
      } | null>)
    | undefined;
  readonly getTemplateYaml?: ((id: string) => Promise<string | null>) | undefined;
  readonly factoryName?: string | undefined;
  readonly processId?: string | undefined;
  readonly requestShutdown?: ((reason: string) => void) | undefined;
}

interface AdminServerHandle {
  readonly endpoint: string;
  readonly wsHub: WSHub | null;
  stop(): Promise<void>;
}

function buildRouteKey(method: string, path: string): string {
  return `${method} ${path}`;
}

function adminPath(path: string): string {
  return `${ADMIN_API_PREFIX}${path}`;
}

const routeDefsByKey = new Map(
  AdminEndpoints.map((endpoint) => [buildRouteKey(endpoint.method, endpoint.path), endpoint]),
);

function route(
  method: RouteEntry["method"],
  path: string,
  handler: RouteHandler,
  options?: { readonly omitBody?: boolean },
): RouteEntry {
  const prefixedPath = adminPath(path);
  const definition = routeDefsByKey.get(buildRouteKey(method, prefixedPath));
  if (!definition) {
    throw new Error(`Missing shared admin route definition for ${method} ${prefixedPath}`);
  }
  return {
    ...definition,
    ...(options?.omitBody ? { body: undefined } : {}),
    handler,
  } as RouteEntry;
}

const SHUTDOWN_GRACE_MS = 250;

const routes: readonly RouteEntry[] = [
  route("GET", "/openapi.json", handleOpenApiDocument),
  route("GET", "/healthz", handleHealth),
  route("GET", "/readyz", handleReady),
  route("GET", "/metrics", handleMetrics),
  route("GET", "/state", handleState),
  route("GET", "/bootstrap", handleBootstrap),
  route("POST", "/commands", handleCommandRequest, { omitBody: true }),
  route("GET", "/detroit/presenter", handleDetroitPresenter),
  route("POST", "/detroit/presenter", handleDetroitPresenter),
  route("POST", "/shutdown", handleShutdown),
  route("GET", "/assets/:id", handleAssetDetail),
  route("GET", "/models/:name", handleModelDetail),
  route("GET", "/events", handleEvents),
  route("GET", "/catalog/models", handleCatalogModels),
  route("GET", "/catalog/models/:name/le-dt.json", handleCatalogModelLeDt),
  route("GET", "/catalog/models/:name/yaml", handleCatalogModelYaml),
  route("GET", "/catalog/models/:name", handleCatalogModelDetail),
  route("GET", "/catalog/templates/:id/le-template.json", handleCatalogTemplateExport),
  route("GET", "/catalog/templates/:id/le-tags.csv", handleCatalogTemplateExport),
  route("GET", "/catalog/templates/:id/yaml", handleCatalogTemplateYaml),
  route("GET", "/catalog/templates/:id", handleCatalogTemplateDetail),
  route("GET", "/catalog/templates", handleCatalogTemplates),
  route("GET", "/templates", handleTemplates),
  route("GET", "/manifest", handleManifest),
  route("POST", "/auth/login", handleLogin),
  route("POST", "/auth/logout", handleLogout),
  route("PUT", "/auth/password", handlePasswordChange),
  route("GET", "/auth/status", handleAuthStatus),
  route("GET", "/ws", handleWebSocketUpgrade),
  route("GET", "/integrations/le/operations", handleIntegrationOperations),
  route("GET", "/integrations/le/targets", handleIntegrationTargetList),
  route("POST", "/integrations/le/targets", handleIntegrationTargetCreate),
  route("POST", "/integrations/le/targets/test", handleIntegrationConnectionTest),
  route("GET", "/integrations/le/targets/:id", handleIntegrationTargetDetail),
  route("GET", "/integrations/le/targets/:id/deployments", handleIntegrationTargetDeployments),
  route("PUT", "/integrations/le/targets/:id", handleIntegrationTargetUpdate),
  route("DELETE", "/integrations/le/targets/:id", handleIntegrationTargetDelete),
  route("POST", "/integrations/le/plan", handleIntegrationPlanRoute),
  route("POST", "/integrations/le/apply", handleIntegrationApplyRoute),
  route("POST", "/integrations/le/cleanup/plan", handleIntegrationCleanupPlanRoute),
  route("POST", "/integrations/le/cleanup", handleIntegrationCleanupRoute),
  route(
    "POST",
    "/integrations/le/operations/:operationId/cancel",
    handleIntegrationCancelOperation,
  ),
  route("POST", "/integrations/le/apply/stream", handleIntegrationApplyStreamRoute),
  route("POST", "/integrations/le/cleanup/stream", handleIntegrationCleanupStreamRoute),
  route("OPTIONS", "/view/commands", handleViewPreflight),
  route("POST", "/view/commands", handleViewCommand, { omitBody: true }),
];

function isAdminApiPath(pathname: string): boolean {
  return pathname === ADMIN_API_PREFIX || pathname.startsWith(`${ADMIN_API_PREFIX}/`);
}

const ROOT_CONSOLE_ADMIN_CONFLICT_PATH = "/events";

function pathSegments(pathname: string): readonly string[] {
  if (pathname === "/") return [];
  return pathname.split("/").filter((segment) => segment.length > 0);
}

const rootAdminPathPatterns = AdminEndpoints.map((endpoint) =>
  pathSegments(endpoint.path.slice(ADMIN_API_PREFIX.length)),
);

function matchesPathPattern(
  pathnameSegments: readonly string[],
  patternSegments: readonly string[],
): boolean {
  return (
    pathnameSegments.length === patternSegments.length &&
    patternSegments.every(
      (segment, index) => segment.startsWith(":") || segment === pathnameSegments[index],
    )
  );
}

function isRootAdminApiLikePath(pathname: string): boolean {
  const segments = pathSegments(pathname);
  return rootAdminPathPatterns.some((pattern) => matchesPathPattern(segments, pattern));
}

function isConsoleDocumentRequest(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (request.headers.get("sec-fetch-mode") === "navigate") return true;
  if (request.headers.get("sec-fetch-dest") === "document") return true;

  const firstAccepted = request.headers.get("accept")?.split(",")[0]?.trim().toLowerCase();
  return firstAccepted === "text/html" || firstAccepted === "application/xhtml+xml";
}

function canonicalPathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

function shouldRejectRootAdminApiPath(request: Request, pathname: string): boolean {
  if (!isRootAdminApiLikePath(pathname)) return false;
  return (
    canonicalPathname(pathname) !== ROOT_CONSOLE_ADMIN_CONFLICT_PATH ||
    !isConsoleDocumentRequest(request)
  );
}

async function validateBasicAuth(
  request: Request,
  auth: AdminServerAuth,
  peerAddress: string | undefined,
): Promise<BasicAuthResult> {
  if (auth.anonymousMode) return { status: "missing" };
  const header = request.headers.get("authorization");
  const match = header?.match(/^Basic\s+(.+)$/i);
  if (!match) return { status: "missing" };

  let decoded: string;
  try {
    decoded = Buffer.from(match[1] ?? "", "base64").toString("utf8");
  } catch {
    return { status: "invalid" };
  }

  const separator = decoded.indexOf(":");
  if (separator < 0) return { status: "invalid" };
  const username = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  const key = authFailureKey(peerAddress, username);
  if (isAuthRateLimited(key)) {
    return {
      status: "throttled",
      response: errorResponse(
        "UNAUTHORIZED",
        "Too many login attempts.",
        "Wait before trying again.",
        undefined,
        429,
      ),
    };
  }

  if (username !== ADMIN_USERNAME || password.length === 0) {
    recordAuthFailure(key);
    return { status: "invalid" };
  }

  if (!(await auth.verifyPassword(password))) {
    recordAuthFailure(key);
    return { status: "invalid" };
  }

  clearAuthFailures(key);
  return { status: "ok", username };
}

function isViewTokenRequest(request: Request, viewToken: string | null): boolean {
  if (!viewToken) return false;
  const url = new URL(request.url);
  if (url.pathname !== adminPath("/ws")) return false;
  const supplied = Buffer.from(url.searchParams.get("token") ?? "");
  const expected = Buffer.from(viewToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function buildContext(
  options: AdminServerOptions,
  server: Bun.Server<WSClientData>,
  wsHub: WSHub | null,
  consoleDir: string | null,
  request: Request,
  viewToken: string | null,
  controlToken: string,
): Promise<AdminRouteContext> {
  const sessionId = extractSessionId(request);
  const session =
    sessionId && !options.auth.anonymousMode ? options.auth.sessionStore.validate(sessionId) : null;
  let basicAuthUsername: string | null = null;
  let basicAuth: Promise<BasicAuthResult> | null = null;

  async function resolveBasicAuth(): Promise<BasicAuthResult> {
    if (basicAuthUsername) return { status: "ok", username: basicAuthUsername };
    if (session) return { status: "missing" };

    basicAuth ??= validateBasicAuth(request, options.auth, server.requestIP(request)?.address);
    const result = await basicAuth;
    if (result.status === "ok") {
      basicAuthUsername = result.username;
    }
    return result;
  }

  return {
    request,
    url: new URL(request.url),
    server,
    session,
    sessionId,
    basicAuthUsername,
    resolveBasicAuth,
    viewToken,
    viewTokenAuthorized: isViewTokenRequest(request, viewToken),
    controlToken,
    controlLocalOnly: isLoopbackHost(options.network.host),
    engine: options.engine,
    presenter: options.presenter,
    auth: options.auth,
    wsHub,
    eventLog: options.eventLog,
    tickIntervalMs: options.network.tickIntervalMs,
    getLastTickProgressAt: options.protocols.getLastTickProgressAt,
    consoleDir: consoleDir ?? undefined,
    factoryName: options.factoryName,
    processId: options.processId,
    requestShutdown: options.requestShutdown,
    getCatalog: options.getCatalog,
    getCatalogModels: options.getCatalogModels,
    getCatalogModelSchema: options.getCatalogModelSchema,
    getModelYaml: options.getModelYaml,
    getLeDtJson: options.getLeDtJson,
    getTemplateDetail: options.getTemplateDetail,
    getLeExport: options.getLeExport,
    getTemplateYaml: options.getTemplateYaml,
    getContentCatalog: options.getContentCatalog,
  };
}

async function serveConsoleAsset(
  request: Request,
  pathname: string,
  consoleDir: string,
  consoleIndexFile: Bun.BunFile,
): Promise<Response> {
  if (pathname !== "/") {
    const resolvedFile = resolve(consoleDir, `.${pathname}`);
    if (isWithinConsoleDir(resolvedFile, consoleDir)) {
      const file = Bun.file(resolvedFile);
      if (await file.exists()) {
        return new Response(file);
      }
    }

    if (isStaticFileRequest(pathname)) {
      return errorResponse("NOT_FOUND", "Not found.");
    }

    if (!isConsoleDocumentRequest(request)) {
      return errorResponse("NOT_FOUND", "Not found.");
    }
  }

  return new Response(consoleIndexFile);
}

function isStaticFileRequest(pathname: string): boolean {
  const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
  return lastSegment.includes(".");
}

function isWithinConsoleDir(resolvedFile: string, consoleDir: string): boolean {
  return (
    resolvedFile === consoleDir ||
    resolvedFile.startsWith(`${consoleDir}/`) ||
    resolvedFile.startsWith(`${consoleDir}\\`)
  );
}

function startAdminServer(options: AdminServerOptions): AdminServerHandle {
  const { engine } = options;
  const { host, port } = options.network;

  const wsHub = options.ws
    ? new WSHub({
        bus: options.ws.bus,
        controlTokenRequired: !options.auth.anonymousMode || !isLoopbackHost(host),
        snapshotSource: {
          getState: () => engine.getState(),
          getMetrics: () => engine.getMetrics(),
          getLoadedTemplates: () => engine.getLoadedTemplates(),
          getAssetDetails: () => engine.getAssetDetails(),
          getLines: () => engine.getLines(),
          getTimeMultiplier: () => engine.getTimeMultiplier(),
        },
        validateSession: options.auth.anonymousMode
          ? undefined
          : (sessionId) => options.auth.sessionStore.validate(sessionId) !== null,
      })
    : null;

  const viewToken = options.auth.anonymousMode ? null : randomBytes(16).toString("hex");
  const controlToken = options.auth.anonymousMode
    ? randomBytes(32).toString("hex")
    : resolveControlToken();

  const consoleDir = options.consoleDir ? resolve(options.consoleDir) : null;
  const consoleIndexPath = consoleDir ? `${consoleDir}/index.html` : null;
  const consoleIndexFile =
    consoleIndexPath && existsSync(consoleIndexPath) ? Bun.file(consoleIndexPath) : null;

  const server = Bun.serve<WSClientData>({
    hostname: host,
    port,
    async fetch(request, requestServer) {
      try {
        const ctx = await buildContext(
          options,
          requestServer,
          wsHub,
          consoleDir,
          request,
          viewToken,
          controlToken,
        );
        const routeResponse = await dispatch(ctx, routes);
        if (routeResponse !== null) {
          if (routeResponse === undefined) {
            return undefined as unknown as Response;
          }
          return routeResponse;
        }

        if (isAdminApiPath(ctx.url.pathname)) {
          return errorResponse("NOT_FOUND", "Not found.");
        }

        if (
          consoleIndexFile &&
          consoleDir &&
          ctx.url.pathname.startsWith("/assets/") &&
          isStaticFileRequest(ctx.url.pathname)
        ) {
          return await serveConsoleAsset(
            ctx.request,
            ctx.url.pathname,
            consoleDir,
            consoleIndexFile,
          );
        }

        if (shouldRejectRootAdminApiPath(ctx.request, ctx.url.pathname)) {
          return errorResponse(
            "NOT_FOUND",
            "Not found.",
            `Admin API routes live under ${ADMIN_API_PREFIX}.`,
          );
        }

        if (consoleIndexFile && consoleDir) {
          return await serveConsoleAsset(
            ctx.request,
            ctx.url.pathname,
            consoleDir,
            consoleIndexFile,
          );
        }

        return errorResponse("NOT_FOUND", "Not found.");
      } catch (error) {
        const errorId = crypto.randomUUID();
        console.error(`[admin] request failed ${errorId}`, error);
        return errorResponse(
          "INTERNAL_ERROR",
          "Request failed.",
          `Unexpected server error. Reference: ${errorId}.`,
        );
      }
    },
    websocket: wsHub
      ? {
          open(ws) {
            wsHub.onOpen(ws);
          },
          message(ws, message) {
            wsHub.onMessage(ws, message);
          },
          close(ws) {
            wsHub.onClose(ws);
          },
        }
      : {
          open() {},
          message() {},
          close() {},
        },
  });

  return {
    endpoint: `http://${host}:${server.port}`,
    wsHub,
    async stop() {
      options.auth.sessionStore.clear();
      wsHub?.close();
      await Promise.race([server.stop(), Bun.sleep(SHUTDOWN_GRACE_MS)]);
      await server.stop(true);
    },
  };
}

export { isWithinConsoleDir, startAdminServer };
