import type { EngineCoreMetrics } from "@miravo/core";
import type { EngineCommand, ViewCommand } from "@miravo/shared";
import { EngineCommandSchema, ViewCommandSchema } from "@miravo/shared";
import { type ErrorCode, ErrorEnvelopeSchema, errorCodeToHttpStatus } from "@miravo/shared/admin";
import type { z } from "zod";
import { parseRequestBodyBytes } from "./admin-router.ts";

const MAX_JSON_BODY_BYTES = 1024 * 1024;

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface HealthResponseBody {
  readonly status: "ok" | "fail";
  readonly factoryState: EngineCoreMetrics["state"];
  readonly tickCount: number;
  readonly sparkplugEnabled?: boolean;
  readonly sparkplugConnected?: boolean | null;
  readonly mqttEnabled: boolean;
  readonly mqttConnected: boolean | null;
  readonly opcuaEnabled: boolean;
  readonly opcuaConnected: boolean | null;
  readonly s7Enabled?: boolean;
  readonly s7Connected?: boolean | null;
  readonly modbusEnabled: boolean;
  readonly modbusConnected: boolean | null;
  readonly stalled: boolean;
  readonly reason?: string;
  readonly factoryName?: string;
  readonly processId?: string;
}

interface AdminServerStatus {
  readonly status: "ok" | "fail";
  readonly reason?: string;
}

// ---------------------------------------------------------------------------
// Low-level response builders
// ---------------------------------------------------------------------------

export function jsonResponse(
  body: unknown,
  status: number,
  headers?: Readonly<Record<string, string>>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

export function errorResponse(
  code: ErrorCode,
  message: string,
  hint?: string,
  headers?: Readonly<Record<string, string>>,
  status?: number,
): Response {
  return jsonResponse(
    ErrorEnvelopeSchema.parse({
      code,
      message,
      ...(hint ? { hint } : {}),
    }),
    status ?? errorCodeToHttpStatus(code),
    headers,
  );
}

export function yamlResponse(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/yaml; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function plainResponse(body: string, status: number, allow?: string): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      ...(allow ? { allow } : {}),
    },
  });
}

/** Require Content-Type: application/json. Returns an error Response or null. */
export function checkContentType(request: Request): Response | null {
  const ct = request.headers.get("content-type");
  if (ct && ct.split(";")[0]?.trim() === "application/json") return null;
  return errorResponse(
    "INVALID_REQUEST",
    "Unsupported Media Type.",
    "Content-Type must be application/json.",
    undefined,
    415,
  );
}

// ---------------------------------------------------------------------------
// Health / readiness status helpers
// ---------------------------------------------------------------------------

export function livenessStatus(input: {
  readonly core: EngineCoreMetrics;
  readonly stalled: boolean;
}): AdminServerStatus {
  if (input.core.state === "stopped") {
    return { status: "fail", reason: 'engine state is "stopped"' };
  }
  if (input.stalled) {
    return { status: "fail", reason: "tick loop stalled" };
  }
  return { status: "ok" };
}

export function readinessStatus(input: {
  readonly core: EngineCoreMetrics;
  readonly stalled: boolean;
  readonly sparkplugEnabled?: boolean;
  readonly sparkplugConnected?: boolean | null;
  readonly mqttEnabled: boolean;
  readonly mqttConnected: boolean;
  readonly opcuaEnabled: boolean;
  readonly opcuaConnected: boolean;
  readonly s7Enabled?: boolean;
  readonly s7Connected?: boolean | null;
  readonly modbusEnabled: boolean;
  readonly modbusConnected: boolean;
}): AdminServerStatus {
  if (input.core.state !== "running") {
    return { status: "fail", reason: `engine state is "${input.core.state}"` };
  }
  if (input.stalled) {
    return { status: "fail", reason: "tick loop stalled" };
  }
  if (input.sparkplugEnabled && !input.sparkplugConnected) {
    return { status: "fail", reason: "sparkplug disconnected" };
  }
  if (input.mqttEnabled && !input.mqttConnected) {
    return { status: "fail", reason: "mqtt disconnected" };
  }
  if (input.opcuaEnabled && !input.opcuaConnected) {
    return { status: "fail", reason: "opcua disconnected" };
  }
  if (input.s7Enabled && !input.s7Connected) return { status: "fail", reason: "s7 disconnected" };
  if (input.modbusEnabled && !input.modbusConnected) {
    return { status: "fail", reason: "modbus disconnected" };
  }
  return { status: "ok" };
}

export function buildHealthBody(input: {
  readonly metrics: { readonly core: EngineCoreMetrics };
  readonly stalled: boolean;
  readonly sparkplugEnabled?: boolean;
  readonly sparkplugConnected?: boolean | null;
  readonly mqttEnabled: boolean;
  readonly mqttConnected: boolean;
  readonly opcuaEnabled: boolean;
  readonly opcuaConnected: boolean;
  readonly s7Enabled?: boolean;
  readonly s7Connected?: boolean | null;
  readonly modbusEnabled: boolean;
  readonly modbusConnected: boolean;
}): Omit<HealthResponseBody, "status" | "reason"> {
  return {
    factoryState: input.metrics.core.state,
    tickCount: input.metrics.core.tickCount,
    sparkplugEnabled: input.sparkplugEnabled ?? false,
    sparkplugConnected: input.sparkplugEnabled ? (input.sparkplugConnected ?? false) : null,
    mqttEnabled: input.mqttEnabled,
    mqttConnected: input.mqttEnabled ? input.mqttConnected : null,
    opcuaEnabled: input.opcuaEnabled,
    opcuaConnected: input.opcuaEnabled ? input.opcuaConnected : null,
    s7Enabled: input.s7Enabled ?? false,
    s7Connected: input.s7Enabled ? (input.s7Connected ?? false) : null,
    modbusEnabled: input.modbusEnabled,
    modbusConnected: input.modbusEnabled ? input.modbusConnected : null,
    stalled: input.stalled,
  };
}

function extractCorrelationId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const maybeCorrelationId = (payload as Record<string, unknown>)["correlationId"];
  return typeof maybeCorrelationId === "string" ? maybeCorrelationId : undefined;
}

function extractCommandType(payload: unknown): string {
  if (typeof payload !== "object" || payload === null) {
    return "unknown";
  }
  const maybeType = (payload as Record<string, unknown>)["type"];
  return typeof maybeType === "string" ? maybeType : "unknown";
}

async function parseCommand<T>(
  request: Request,
  schema: z.ZodType<T>,
  example: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<Response | T> {
  const hint = `Send a valid JSON object. Example: ${example}`;
  const textOrError = await parseRequestBodyBytes(
    request,
    MAX_JSON_BODY_BYTES,
    "Could not read command request body.",
    hint,
  );
  if (textOrError instanceof Response) {
    return Object.keys(headers).length > 0 ? withCorsHeaders(textOrError, headers) : textOrError;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(textOrError) as unknown;
  } catch {
    return errorResponse("INVALID_REQUEST", "Invalid JSON in command request body.", hint, headers);
  }

  const validation = schema.safeParse(payload);
  if (!validation.success) {
    const issues = validation.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    const correlationId = extractCorrelationId(payload);
    return errorResponse(
      "INVALID_REQUEST",
      "Invalid command request body.",
      `Command "${extractCommandType(payload)}" failed validation: ${issues}`,
      correlationId ? { ...headers, "x-correlation-id": correlationId } : headers,
    );
  }

  return validation.data;
}

export function parseCommandRequest(request: Request): Promise<Response | EngineCommand> {
  return parseCommand(request, EngineCommandSchema, '{"type":"pause"}');
}

/** Parse a view command; errors carry the control route's CORS headers. */
export function parseViewCommandRequest(
  request: Request,
  corsHeaders: Readonly<Record<string, string>>,
): Promise<Response | ViewCommand> {
  return parseCommand(
    request,
    ViewCommandSchema,
    '{"type":"setMember","assetId":"pump-001","member":"run_command","value":true}',
    corsHeaders,
  );
}

async function withCorsHeaders(
  response: Response,
  corsHeaders: Readonly<Record<string, string>>,
): Promise<Response> {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(corsHeaders)) headers.set(name, value);
  return new Response(await response.text(), { status: response.status, headers });
}
