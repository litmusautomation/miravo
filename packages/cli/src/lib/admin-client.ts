import { Buffer } from "node:buffer";
import type {
  CommandResult,
  EngineCommand,
  EngineMetricsSnapshot,
  EngineStateSnapshot,
  LoadedTemplate,
  Manifest,
} from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import {
  ADMIN_API_PREFIX,
  ADMIN_USERNAME,
  ApiError,
  CommandResultSchema,
  ConsoleBootstrapResponseSchema,
  DEFAULT_ADMIN_PASSWORD,
  EngineMetricsSnapshotSchema,
  EngineStateSnapshotSchema,
  ErrorEnvelopeSchema,
  LoadedTemplateSchema,
  ManifestSchema,
} from "@miravo/shared/admin";
import { z } from "zod";
import { loadCredential } from "./auth-store.ts";
import { TransportError, writeCliWarning } from "./cli-errors.ts";

const ADMIN_AUTH_GUIDANCE =
  "Set MIRAVO_ADMIN_PASSWORD or change the admin password via the console.";
const DEFAULT_ADMIN_URL_FIX = "Check that Miravo is running and the admin URL is correct.";
const UNREACHABLE_FIX = "Start one with 'miravo start', or pass --admin-url <url>.";

const ADMIN_URL_OPTION_DESCRIPTION = "Admin API URL [env: MIRAVO_ADMIN_URL]";
const TIMEOUT_OPTION_DESCRIPTION = "Request timeout in seconds [default: 5]";

interface RequestJsonOptions<T> {
  readonly baseUrl: string;
  readonly path: string;
  readonly timeoutMs: number;
  readonly schema: z.ZodType<T>;
  readonly machineReadable?: boolean;
  readonly method?: "GET" | "POST";
  readonly body?: string;
}

function adminApiPath(path: string): string {
  return `${ADMIN_API_PREFIX}${path}`;
}

interface ConfiguredAdminUrlResolution {
  readonly adminUrl: string;
  readonly source: "explicit" | "env";
}

function resolveConfiguredAdminUrl(adminUrl?: string): ConfiguredAdminUrlResolution | null {
  if (adminUrl !== undefined) {
    return {
      adminUrl: parseAdminUrl(adminUrl),
      source: "explicit",
    };
  }

  const envAdminUrl = Bun.env["MIRAVO_ADMIN_URL"];
  if (envAdminUrl && envAdminUrl.trim().length > 0) {
    return {
      adminUrl: parseAdminUrl(envAdminUrl),
      source: "env",
    };
  }

  return null;
}

function parseAdminUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new MiravoError(
      `Invalid admin URL: "${input}".`,
      "Pass --admin-url with a full HTTP URL such as http://127.0.0.1:8080.",
    );
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MiravoError(
      `Invalid admin URL protocol: "${url.protocol}".`,
      "Pass an HTTP or HTTPS URL such as http://127.0.0.1:8080.",
    );
  }

  return url.toString().replace(/\/$/, "");
}

let warnedDefaultCredentials = false;

function resetAdminClientStateForTest(): void {
  warnedDefaultCredentials = false;
}

async function resolveAdminPasswordForRequest(): Promise<string> {
  const envPassword = Bun.env["MIRAVO_ADMIN_PASSWORD"];
  if (envPassword && envPassword.trim().length > 0) {
    return envPassword;
  }

  const credential = await loadCredential();
  if (credential) {
    return credential.password;
  }

  return DEFAULT_ADMIN_PASSWORD;
}

function warnDefaultCredentialsRejected(password: string, machineReadable: boolean): void {
  if (password !== DEFAULT_ADMIN_PASSWORD || warnedDefaultCredentials || machineReadable) return;
  warnedDefaultCredentials = true;
  writeCliWarning(
    "the server requires auth and the default admin credentials were rejected",
    "set MIRAVO_ADMIN_PASSWORD to the password you chose in the Console",
  );
}

function buildRequestHeaders(password: string, body?: string): Record<string, string> {
  const credentials = Buffer.from(`${ADMIN_USERNAME}:${password}`, "utf8").toString("base64");
  const headers: Record<string, string> = {
    authorization: `Basic ${credentials}`,
  };
  if (body) {
    headers["content-type"] = "application/json";
  }
  return headers;
}

async function getAuthenticatedRequestHeaders(): Promise<Record<string, string>> {
  const password = await resolveAdminPasswordForRequest();
  return buildRequestHeaders(password);
}

function parseApiError(status: number, body: unknown): ApiError | null {
  const parsed = ErrorEnvelopeSchema.safeParse(body);
  if (!parsed.success) {
    return null;
  }

  return new ApiError({
    code: parsed.data.code,
    status,
    message: parsed.data.message,
    hint: parsed.data.hint,
  });
}

function withAuthGuidance(fix?: string): string {
  if (!fix || fix.trim().length === 0) {
    return ADMIN_AUTH_GUIDANCE;
  }
  if (fix.includes("MIRAVO_ADMIN_PASSWORD") || fix.includes("admin password via the console")) {
    return fix;
  }
  return `${fix} ${ADMIN_AUTH_GUIDANCE}`;
}

function miravoErrorFromApiError(apiError: ApiError): MiravoError {
  const error = new MiravoError(
    apiError.message,
    apiError.status === 401
      ? withAuthGuidance(apiError.hint)
      : (apiError.hint ?? DEFAULT_ADMIN_URL_FIX),
    apiError.code,
  );
  return Object.assign(error, { cause: apiError });
}

function adminHttpError(requestUrl: string, status: number, body: unknown): MiravoError {
  const apiError = parseApiError(status, body);
  if (ApiError.is(apiError)) {
    return miravoErrorFromApiError(apiError);
  }
  return new TransportError(
    `Miravo at ${new URL(requestUrl).origin} returned HTTP ${status}`,
    "Check that Miravo is running and the admin request is valid.",
  );
}

async function adminResponseError(requestUrl: string, response: Response): Promise<MiravoError> {
  const body: unknown = await response.json().catch(() => undefined);
  return adminHttpError(requestUrl, response.status, body);
}

async function requestJson<T>(options: RequestJsonOptions<T>): Promise<T> {
  const password = await resolveAdminPasswordForRequest();
  const requestUrl = new URL(adminApiPath(options.path), `${options.baseUrl}/`).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetch(requestUrl, {
        method: options.method ?? "GET",
        headers: buildRequestHeaders(password, options.body),
        body: options.body,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new TransportError(
          `Miravo at ${options.baseUrl} did not answer within ${options.timeoutMs}ms`,
          "Check that Miravo is running and the admin URL is reachable, or raise --timeout.",
          "TIMEOUT",
        );
      }

      throw Object.assign(
        new TransportError(`cannot reach Miravo at ${options.baseUrl}`, UNREACHABLE_FIX),
        { cause: error },
      );
    }

    const text = await response.text();
    let parsedJson: unknown;
    if (text.length > 0) {
      try {
        parsedJson = JSON.parse(text);
      } catch {
        throw new MiravoError(
          `Miravo at ${options.baseUrl} returned invalid JSON.`,
          "Check the Miravo admin server logs and retry.",
        );
      }
    }

    if (!response.ok) {
      if (response.status === 401) {
        warnDefaultCredentialsRejected(password, options.machineReadable ?? false);
      }
      throw adminHttpError(requestUrl, response.status, parsedJson);
    }

    const validation = options.schema.safeParse(parsedJson);
    if (!validation.success || validation.data === undefined) {
      throw new MiravoError(
        `Miravo at ${options.baseUrl} returned an unexpected payload.`,
        "Check that the Miravo CLI and server are running the same version.",
      );
    }

    return validation.data;
  } finally {
    clearTimeout(timer);
  }
}

async function getAdminMetrics(
  adminUrl: string,
  timeoutMs: number,
  machineReadable = false,
): Promise<EngineMetricsSnapshot> {
  return requestJson({
    baseUrl: adminUrl,
    path: "/metrics",
    timeoutMs,
    schema: EngineMetricsSnapshotSchema,
    machineReadable,
  });
}

async function getAdminState(
  adminUrl: string,
  timeoutMs: number,
  machineReadable = false,
): Promise<EngineStateSnapshot> {
  return requestJson({
    baseUrl: adminUrl,
    path: "/state",
    timeoutMs,
    schema: EngineStateSnapshotSchema,
    machineReadable,
  });
}

async function getAdminTemplates(
  adminUrl: string,
  timeoutMs: number,
  machineReadable = false,
): Promise<readonly LoadedTemplate[]> {
  return requestJson({
    baseUrl: adminUrl,
    path: "/templates",
    timeoutMs,
    schema: z.array(LoadedTemplateSchema),
    machineReadable,
  });
}

async function getAdminSnapshot(
  adminUrl: string,
  timeoutMs: number,
  machineReadable = false,
): Promise<{
  readonly metrics: EngineMetricsSnapshot;
  readonly state: EngineStateSnapshot;
  readonly templates: readonly LoadedTemplate[];
}> {
  const [metrics, state, templates] = await Promise.all([
    getAdminMetrics(adminUrl, timeoutMs, machineReadable),
    getAdminState(adminUrl, timeoutMs, machineReadable),
    getAdminTemplates(adminUrl, timeoutMs, machineReadable),
  ]);
  return { metrics, state, templates };
}

async function getAdminViewTokens(
  adminUrl: string,
  timeoutMs: number,
  machineReadable = false,
): Promise<{ viewToken?: string | undefined; controlToken?: string | undefined }> {
  const bootstrap = await requestJson({
    baseUrl: adminUrl,
    path: "/bootstrap",
    timeoutMs,
    schema: ConsoleBootstrapResponseSchema,
    machineReadable,
  });
  return bootstrap.authenticated
    ? { viewToken: bootstrap.viewToken, controlToken: bootstrap.controlToken }
    : {};
}

async function executeAdminCommand(
  adminUrl: string,
  command: EngineCommand,
  timeoutMs: number,
  machineReadable = false,
): Promise<CommandResult> {
  return requestJson({
    baseUrl: adminUrl,
    path: "/commands",
    timeoutMs,
    schema: CommandResultSchema,
    machineReadable,
    method: "POST",
    body: JSON.stringify(command),
  });
}

async function getManifest(
  adminUrl: string,
  timeoutMs: number,
  machineReadable = false,
): Promise<Manifest> {
  return requestJson({
    baseUrl: adminUrl,
    path: "/manifest",
    timeoutMs,
    schema: ManifestSchema,
    machineReadable,
  });
}

async function requestAdminShutdown(
  adminUrl: string,
  timeoutMs: number,
  machineReadable = false,
): Promise<void> {
  await requestJson({
    baseUrl: adminUrl,
    path: "/shutdown",
    timeoutMs,
    schema: z.object({
      status: z.string(),
    }),
    machineReadable,
    method: "POST",
    body: JSON.stringify({ reason: "miravo stop" }),
  });
}

export {
  ADMIN_URL_OPTION_DESCRIPTION,
  adminResponseError,
  executeAdminCommand,
  getAdminSnapshot,
  getAdminState,
  getAdminViewTokens,
  getAuthenticatedRequestHeaders,
  getManifest,
  requestAdminShutdown,
  resetAdminClientStateForTest,
  resolveConfiguredAdminUrl,
  TIMEOUT_OPTION_DESCRIPTION,
};
