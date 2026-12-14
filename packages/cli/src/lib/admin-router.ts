import type { ContentCatalog, EngineCoreMetrics, EventLog, EventLogQuery } from "@miravo/core";
import type {
  AvailableAdapter,
  CatalogModel,
  CatalogTemplate,
  CatalogTemplateDetail,
  IntegrationExposedPorts,
  ModelSchema,
  ProtocolName,
} from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import type { z } from "zod";
import { checkContentType, errorResponse, jsonResponse, yamlResponse } from "./admin-responses.ts";
import type { PresenterRuntime } from "./detroit-presenter/runtime.ts";
import type { Session, SessionStore } from "./session-store.ts";
import {
  extractBearerToken,
  isLocalOrigin,
  isLoopbackHost,
  isLoopbackPeer,
  secretsEqual,
  viewControlCorsHeaders,
} from "./view-control.ts";
import type { WSClientData, WSHub } from "./ws-hub.ts";

interface AdminEngine {
  getMetrics(): {
    readonly core: EngineCoreMetrics;
    readonly adapters: ReadonlyArray<{
      readonly name: string;
      readonly metrics: { readonly connected: boolean };
    }>;
  };
  getAvailableAdapters(): readonly AvailableAdapter[];
  getState(): import("@miravo/core").EngineStateSnapshot;
  execute(
    command: import("@miravo/shared").EngineCommand,
  ): Promise<import("@miravo/shared").CommandResult>;
  getAssetDetail(id: string): import("@miravo/shared").AssetDetail | undefined;
  getAssetDetails(): import("@miravo/shared").AssetDetailSnapshot[];
  getLines(): NonNullable<import("@miravo/core").EngineStateSnapshot["lines"]>;
  getTimeMultiplier(): number;
  getModelSchema(name: string): ModelSchema | undefined;
  getEventLog(query?: EventLogQuery): import("@miravo/shared").EventLogResult;
  getLoadedTemplates(): readonly import("@miravo/shared").LoadedTemplate[];
  getManifest(): import("@miravo/shared").Manifest;
}

interface AdminAuthContext {
  readonly verifyPassword: (password: string) => Promise<boolean>;
  readonly isDefaultPassword: boolean;
  readonly sessionStore: SessionStore;
  readonly changePassword: (oldPassword: string, newPassword: string) => Promise<void>;
  readonly anonymousMode?: boolean;
}

interface AdminRouteContext {
  readonly request: Request;
  readonly url: URL;
  readonly server: Bun.Server<WSClientData>;
  readonly session: Session | null;
  readonly sessionId: string | null;
  basicAuthUsername: string | null;
  readonly resolveBasicAuth: () => Promise<BasicAuthResult>;
  readonly viewToken: string | null;
  readonly viewTokenAuthorized: boolean;
  readonly controlToken: string;
  readonly controlLocalOnly: boolean;
  readonly engine: AdminEngine;
  readonly presenter?: PresenterRuntime;
  readonly auth: AdminAuthContext;
  readonly wsHub: WSHub | null;
  readonly eventLog?: EventLog | undefined;
  readonly tickIntervalMs: number;
  readonly getLastTickProgressAt: () => number;
  readonly consoleDir?: string | undefined;
  readonly factoryName?: string | undefined;
  readonly processId?: string | undefined;
  readonly requestShutdown?: ((reason: string) => void) | undefined;
  readonly getCatalog?:
    | (() => readonly CatalogTemplate[] | Promise<readonly CatalogTemplate[]>)
    | undefined;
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
      ) => Promise<{ templateJson: string; tagsCSV: string } | null>)
    | undefined;
  readonly getTemplateYaml?: ((id: string) => Promise<string | null>) | undefined;
  readonly getContentCatalog?: (() => ContentCatalog) | undefined;
}

type BasicAuthResult =
  | { readonly status: "missing" | "invalid" }
  | { readonly status: "throttled"; readonly response: Response }
  | { readonly status: "ok"; readonly username: string };

interface RouteInput {
  readonly params: unknown;
  readonly query: unknown;
  readonly body: unknown;
}

type RouteHandler = (input: RouteInput, ctx: AdminRouteContext) => Promise<unknown> | unknown;

const MAX_JSON_BODY_BYTES = 1024 * 1024;

interface RouteEntry {
  readonly method: "GET" | "POST" | "PUT" | "DELETE" | "OPTIONS";
  readonly path: string;
  readonly auth: "required" | "none" | "view-control";
  readonly params?: z.ZodType;
  readonly query?: z.ZodType;
  readonly body?: z.ZodType;
  readonly response:
    | { readonly kind: "json"; readonly schema: z.ZodType }
    | { readonly kind: "yaml" }
    | { readonly kind: "passthrough" };
  readonly description: string;
  readonly handler: RouteHandler;
}

interface MatchedRoute {
  readonly pattern: string;
  readonly params: Record<string, string>;
  readonly literalCount: number;
  readonly segmentCount: number;
  readonly entries: readonly RouteEntry[];
}

function splitPath(pathname: string): readonly string[] {
  if (pathname === "/") return [];
  return pathname.split("/").filter((segment) => segment.length > 0);
}

function parseQuery(searchParams: URLSearchParams): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [key, value] of searchParams) {
    query[key] = value;
  }
  return query;
}

function validatePathParam(name: string, value: string): Response | null {
  if (value.includes("/") || value.includes("\\") || value.includes("..")) {
    return errorResponse(
      "INVALID_REQUEST",
      `Invalid path parameter "${name}".`,
      'Path parameters cannot contain "/", "\\", or "..".',
    );
  }
  return null;
}

function tryMatchRoute(pathname: string, route: RouteEntry): MatchedRoute | null {
  const pathnameSegments = splitPath(pathname);
  const routeSegments = splitPath(route.path);
  if (pathnameSegments.length !== routeSegments.length) {
    return null;
  }

  const params: Record<string, string> = {};
  let literalCount = 0;

  for (const [index, routeSegment] of routeSegments.entries()) {
    const actualSegment = pathnameSegments[index];
    if (!actualSegment) {
      return null;
    }

    if (routeSegment.startsWith(":")) {
      const paramName = routeSegment.slice(1);
      let decoded: string;
      try {
        decoded = decodeURIComponent(actualSegment);
      } catch {
        return null;
      }
      params[paramName] = decoded;
      continue;
    }

    if (routeSegment !== actualSegment) {
      return null;
    }
    literalCount++;
  }

  return {
    pattern: route.path,
    params,
    literalCount,
    segmentCount: routeSegments.length,
    entries: [route],
  };
}

function selectBestMatch(pathname: string, routes: readonly RouteEntry[]): MatchedRoute | null {
  const byPattern = new Map<string, MatchedRoute>();

  for (const route of routes) {
    const match = tryMatchRoute(pathname, route);
    if (!match) {
      continue;
    }

    const existing = byPattern.get(match.pattern);
    if (existing) {
      byPattern.set(match.pattern, { ...existing, entries: [...existing.entries, route] });
      continue;
    }
    byPattern.set(match.pattern, match);
  }

  let best: MatchedRoute | null = null;
  for (const match of byPattern.values()) {
    if (
      !best ||
      match.literalCount > best.literalCount ||
      (match.literalCount === best.literalCount && match.segmentCount > best.segmentCount)
    ) {
      best = match;
    }
  }

  return best;
}

function validateSchema(
  schema: z.ZodType | undefined,
  value: unknown,
  kind: "path parameters" | "query string" | "request body" | "response body",
): { ok: true; data: unknown } | { ok: false; response: Response } {
  if (!schema) {
    return { ok: true, data: value };
  }

  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return { ok: true, data: parsed.data };
  }

  return {
    ok: false,
    response: errorResponse(
      kind === "response body" ? "INTERNAL_ERROR" : "INVALID_REQUEST",
      `Invalid ${kind}.`,
      parsed.error.issues.map((issue) => issue.message).join("; "),
    ),
  };
}

async function parseRequestBody(request: Request, schema: z.ZodType): Promise<unknown | Response> {
  const textOrError = await parseRequestBodyBytes(request, MAX_JSON_BODY_BYTES);
  if (textOrError instanceof Response) {
    return textOrError;
  }
  const text = textOrError;
  if (text.trim().length === 0) {
    const parsed = validateSchema(schema, {}, "request body");
    return parsed.ok ? parsed.data : parsed.response;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return errorResponse(
      "INVALID_REQUEST",
      "Invalid JSON body.",
      "Request body must be valid JSON.",
    );
  }

  const parsed = validateSchema(schema, payload, "request body");
  return parsed.ok ? parsed.data : parsed.response;
}

async function parseRequestBodyBytes(
  request: Request,
  capBytes: number,
  readErrorMessage = "Could not read request body.",
  readErrorHint = "Retry with a valid JSON request body.",
): Promise<string | Response> {
  const contentTypeError = checkContentType(request);
  if (contentTypeError) {
    return contentTypeError;
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength) {
    const bytes = Number(declaredLength);
    if (Number.isFinite(bytes) && bytes > capBytes) {
      return requestBodyTooLargeResponse(capBytes);
    }
  }

  if (!request.body) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > capBytes) {
        await reader.cancel().catch(() => {});
        return requestBodyTooLargeResponse(capBytes);
      }
      chunks.push(value);
    }
  } catch {
    return errorResponse("INVALID_REQUEST", readErrorMessage, readErrorHint);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function requestBodyTooLargeResponse(capBytes: number): Response {
  return errorResponse(
    "INVALID_REQUEST",
    "Request body too large.",
    `JSON request bodies are limited to ${capBytes} bytes.`,
    undefined,
    413,
  );
}

function checkViewRouteAuth(ctx: AdminRouteContext): Response | null {
  const cors = viewControlCorsHeaders(ctx.request);
  if (!ctx.controlLocalOnly) {
    return errorResponse(
      "VIEW_LOCAL_ONLY",
      "External-view control needs a loopback-bound admin server.",
      "Restart with --admin-host 127.0.0.1 (the default) to send view commands.",
      cors,
    );
  }
  const peer = ctx.server.requestIP(ctx.request)?.address;
  if (!isLoopbackPeer(peer)) {
    return errorResponse(
      "VIEW_PEER_DENIED",
      "External-view endpoints accept only loopback connections.",
      "Send view commands from the same machine over 127.0.0.1 or ::1.",
      cors,
    );
  }
  if (!isLoopbackHost(ctx.request.headers.get("host"))) {
    return errorResponse(
      "VIEW_PEER_DENIED",
      "External-view endpoints accept only a loopback Host.",
      "Address the admin server as 127.0.0.1, ::1 or localhost.",
      cors,
    );
  }
  if (ctx.request.method === "OPTIONS") return null;
  if (ctx.auth.anonymousMode) {
    if (isLocalOrigin(ctx.request.headers.get("origin"))) return null;
    return errorResponse(
      "VIEW_PEER_DENIED",
      "External-view commands accept only local pages (file:// or localhost).",
      "Open the view from a file:// path or a localhost page, or start with auth and send the control token.",
      cors,
    );
  }
  const token = extractBearerToken(ctx.request);
  if (!token) {
    return errorResponse(
      "VIEW_TOKEN_MISSING",
      "Control commands require the control token.",
      "Send 'Authorization: Bearer <controlToken>'. Read it from 'miravo status --json'.",
      cors,
    );
  }
  if (!secretsEqual(token, ctx.controlToken)) {
    return errorResponse(
      "VIEW_TOKEN_INVALID",
      "This control token is not valid for this factory home.",
      "Read the current token from 'miravo status --json' and paste fresh Connection JSON.",
      cors,
    );
  }
  return null;
}

async function dispatch(
  ctx: AdminRouteContext,
  routes: readonly RouteEntry[],
): Promise<Response | null | undefined> {
  const matched = selectBestMatch(ctx.url.pathname, routes);
  if (!matched) {
    return null;
  }

  const route = matched.entries.find((entry) => entry.method === ctx.request.method);
  if (!route) {
    const allow = matched.entries
      .map((entry) => entry.method)
      .sort()
      .join(", ");
    return errorResponse(
      "INVALID_REQUEST",
      "Method Not Allowed.",
      `Use one of: ${allow}.`,
      {
        allow,
      },
      405,
    );
  }

  if (route.auth === "view-control") {
    const denial = checkViewRouteAuth(ctx);
    if (denial) return denial;
  }

  if (route.auth === "required" && !ctx.auth.anonymousMode && !ctx.session) {
    const basicAuth = await ctx.resolveBasicAuth();
    if (basicAuth.status === "throttled") {
      return basicAuth.response;
    }
    if (basicAuth.status === "ok") {
      ctx.basicAuthUsername = basicAuth.username;
    }
  }

  if (
    route.auth === "required" &&
    !ctx.auth.anonymousMode &&
    !ctx.session &&
    !ctx.basicAuthUsername &&
    !ctx.viewTokenAuthorized
  ) {
    if (!ctx.sessionId) {
      return errorResponse(
        "UNAUTHORIZED",
        "Unauthorized.",
        `Valid session or Basic Auth required. Log in at ${ADMIN_API_PREFIX}/auth/login or send Authorization: Basic.`,
      );
    }
    return errorResponse(
      "UNAUTHORIZED",
      "Session expired.",
      `Log in again at ${ADMIN_API_PREFIX}/auth/login.`,
    );
  }

  for (const [name, value] of Object.entries(matched.params)) {
    const traversalError = validatePathParam(name, value);
    if (traversalError) {
      return traversalError;
    }
  }

  const parsedParams = validateSchema(route.params, matched.params, "path parameters");
  if (!parsedParams.ok) {
    return parsedParams.response;
  }

  const parsedQuery = validateSchema(route.query, parseQuery(ctx.url.searchParams), "query string");
  if (!parsedQuery.ok) {
    return parsedQuery.response;
  }

  let parsedBody: unknown;
  if (route.body) {
    parsedBody = await parseRequestBody(ctx.request, route.body);
    if (parsedBody instanceof Response) {
      return parsedBody;
    }
  }

  const result = await route.handler(
    {
      params: parsedParams.data,
      query: parsedQuery.data,
      body: parsedBody,
    },
    ctx,
  );

  if (result instanceof Response) {
    return result;
  }

  switch (route.response.kind) {
    case "json": {
      const parsedResponse = validateSchema(route.response.schema, result, "response body");
      if (!parsedResponse.ok) {
        return parsedResponse.response;
      }
      const headers =
        route.auth === "view-control" ? viewControlCorsHeaders(ctx.request) : undefined;
      return jsonResponse(parsedResponse.data, 200, headers);
    }
    case "yaml":
      if (typeof result !== "string") {
        return errorResponse(
          "INTERNAL_ERROR",
          "Invalid response body.",
          "YAML routes must return a string.",
        );
      }
      return yamlResponse(result, 200);
    case "passthrough":
      if (result === undefined) {
        return undefined as unknown as Response;
      }
      if (result instanceof Response) {
        return result;
      }
      return errorResponse(
        "INTERNAL_ERROR",
        "Invalid response body.",
        "Passthrough routes must return a Response.",
      );
  }
}

export type { AdminRouteContext, BasicAuthResult, RouteEntry, RouteHandler, RouteInput };
export { dispatch, parseRequestBodyBytes };
