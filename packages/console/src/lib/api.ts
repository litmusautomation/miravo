import type {
  ChangePasswordResponse,
  CommandResult,
  ConsoleBootstrapResponse,
  EngineCommand,
  LoginResponse,
} from "@miravo/shared";
import {
  ADMIN_API_PREFIX,
  ApiError,
  ErrorEnvelopeSchema,
  type RouteDef,
} from "@miravo/shared/admin";
import { AdminRoutes } from "@/lib/admin-client.generated";
import { persistConsoleUsernameHint } from "@/lib/auth-persistence";
import { queryClient } from "@/lib/query-client";
import { clearPersistedQueryCache, disablePersistence } from "@/lib/query-persistence";
import { clearPersistedSnapshot } from "@/stores/engine-store";

const BASE_URL = import.meta.env.VITE_API_URL?.trim() || ADMIN_API_PREFIX;

function resolveApiUrl(apiBase: string, path: string): string {
  const base = apiBase.trim().replace(/\/+$/, "") || ADMIN_API_PREFIX;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

function clearSessionClientState(): void {
  disablePersistence();
  void queryClient.cancelQueries();
  queryClient.setQueryData<ConsoleBootstrapResponse>(["bootstrap"], { authenticated: false });
  queryClient.removeQueries({
    predicate: (query) => query.queryKey[0] !== "bootstrap",
  });
  clearPersistedQueryCache();
  clearPersistedSnapshot();
  persistConsoleUsernameHint(null);
}

function redirectToLoginInApp(): void {
  if (typeof window === "undefined") return;
  clearSessionClientState();
  if (window.location.pathname === "/login") return;
  window.location.replace("/login");
}

class CommandError extends Error {
  readonly result: CommandResult;
  constructor(result: CommandResult) {
    super(result.message);
    this.name = "CommandError";
    this.result = result;
  }
}

function formatHttpFailureMessage(status: number, statusText: string): string {
  const base = `${status} ${statusText}`;
  if (status === 502 || status === 503 || status === 504) {
    return `${base} — the Miravo server may not be running, or a reverse proxy cannot reach it.`;
  }
  return base;
}

async function parseApiError(res: Response): Promise<ApiError | Error> {
  try {
    const json: unknown = await res.json();
    const parsed = ErrorEnvelopeSchema.safeParse(json);
    if (parsed.success) {
      return new ApiError({
        code: parsed.data.code,
        status: res.status,
        message: parsed.data.message,
        hint: parsed.data.hint,
      });
    }
  } catch {}
  return new Error(formatHttpFailureMessage(res.status, res.statusText));
}

async function login(username: string, password: string): Promise<LoginResponse> {
  return requestJSON("/auth/login", AdminRoutes.authLogin, {
    body: { username, password },
  });
}

async function logout(): Promise<void> {
  await requestJSON("/auth/logout", AdminRoutes.authLogout);
}

function resolveJsonResponseSchema<T>(
  endpoint: RouteDef<unknown, unknown, unknown, T>,
  status: number,
) {
  if (endpoint.response.kind !== "json") {
    throw new Error(
      `requestJSON requires a JSON route definition for ${endpoint.method} ${endpoint.path}`,
    );
  }
  return endpoint.additionalSuccessResponses?.[status] ?? endpoint.response.schema;
}

async function requestJSON<T>(
  path: string,
  endpoint: RouteDef<unknown, unknown, unknown, T>,
  options: {
    readonly body?: unknown;
    readonly init?: Omit<RequestInit, "body" | "credentials" | "method">;
  } = {},
): Promise<T> {
  const { body, init } = options;
  const requestInit: RequestInit = {
    method: endpoint.method,
    credentials: "include",
    ...init,
  };

  if (endpoint.body) {
    const parsedBody = endpoint.body.safeParse(body);
    if (!parsedBody.success) {
      throw new Error(
        `Invalid request for ${endpoint.method} ${endpoint.path}: ${parsedBody.error.message}`,
      );
    }
    requestInit.headers = {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    };
    requestInit.body = JSON.stringify(parsedBody.data);
  } else if (body !== undefined) {
    throw new Error(`Route ${endpoint.method} ${endpoint.path} does not accept a JSON body.`);
  }

  const res = await fetch(resolveApiUrl(BASE_URL, path), requestInit);
  if (res.status === 401 && endpoint.auth === "required") {
    redirectToLoginInApp();
    throw new Error("Session expired");
  }
  if (!res.ok) throw await parseApiError(res);

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new Error(`Invalid JSON response for ${endpoint.method} ${endpoint.path}`);
  }

  const schema = resolveJsonResponseSchema(endpoint, res.status);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `Invalid response for ${endpoint.method} ${endpoint.path}: ${parsed.error.message}`,
    );
  }

  return parsed.data;
}

async function changePassword(
  oldPassword: string,
  newPassword: string,
): Promise<ChangePasswordResponse> {
  return requestJSON("/auth/password", AdminRoutes.authPassword, {
    body: { oldPassword, newPassword },
  });
}

async function getBootstrap(): Promise<ConsoleBootstrapResponse> {
  return requestJSON("/bootstrap", AdminRoutes.bootstrap);
}

async function fetchJSON<T>(
  path: string,
  endpoint: RouteDef<unknown, unknown, unknown, T>,
): Promise<T> {
  return requestJSON(path, endpoint);
}

/**
 * Post an engine command. Returns the `CommandResult` on success.
 * Throws `CommandError` on HTTP errors or when the server returns `success: false`.
 */
async function postCommand(command: EngineCommand): Promise<CommandResult> {
  const result = await requestJSON("/commands", AdminRoutes.commands, {
    body: command,
  });
  if (!result.success) {
    throw new CommandError(result);
  }
  return result;
}

async function fetchBlob(path: string, endpoint: RouteDef): Promise<Blob> {
  if (endpoint.response.kind !== "passthrough") {
    throw new Error(
      `fetchBlob requires a passthrough route definition for ${endpoint.method} ${endpoint.path}`,
    );
  }
  const res = await fetch(resolveApiUrl(BASE_URL, path), { credentials: "include" });
  if (res.status === 401 && endpoint.auth === "required") {
    redirectToLoginInApp();
    throw new Error("Session expired");
  }
  if (!res.ok) throw new Error(formatHttpFailureMessage(res.status, res.statusText));
  return res.blob();
}

async function fetchText(path: string, endpoint: RouteDef): Promise<string> {
  if (endpoint.response.kind !== "yaml") {
    throw new Error(
      `fetchText requires a YAML route definition for ${endpoint.method} ${endpoint.path}`,
    );
  }
  const res = await fetch(resolveApiUrl(BASE_URL, path), { credentials: "include" });
  if (res.status === 401 && endpoint.auth === "required") {
    redirectToLoginInApp();
    throw new Error("Session expired");
  }
  if (!res.ok) throw new Error(formatHttpFailureMessage(res.status, res.statusText));
  return res.text();
}

export {
  AdminRoutes,
  BASE_URL,
  CommandError,
  changePassword,
  clearSessionClientState,
  fetchBlob,
  fetchJSON,
  fetchText,
  getBootstrap,
  login,
  logout,
  postCommand,
  redirectToLoginInApp,
  requestJSON,
  resolveApiUrl,
};
