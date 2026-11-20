/**
 * Phase 2: Auth bootstrap — login, EULA, password, API key.
 *
 * LE auth API:
 * - POST /auth/v2/login → { jwtAccess, mustAcceptEULA, mustChangePassword }
 * - PUT /auth/v2/eula — accepts the EULA, returns fresh JWT
 * - PUT /auth/v2/password — changes the password, returns fresh JWT
 * - POST/GET /auth/v2/apikeys — creates and lists API keys
 */

import { basicAuth, bearerAuth, type LEClient } from "./http.js";
import { FatalError, log, poll, retry } from "./retry.js";

const DEFAULT_PASSWORD = "litmusedge";
const DEFAULT_USERNAME = "admin";

interface LoginResponse {
  jwtAccess?: string;
  mustAcceptEULA?: boolean;
  mustChangePassword?: boolean;
  msg?: string;
}

interface LoginResult {
  jwt: string;
  mustAcceptEULA: boolean;
  mustChangePassword: boolean;
}

export interface BootstrapResult {
  apiToken: string;
  apiKeyName: string;
}

export async function bootstrapAuth(
  client: LEClient,
  adminPassword: string,
  apiKeyName: string,
): Promise<BootstrapResult> {
  log("bootstrap", "phase 2: auth bootstrap");

  const loginResult = await stepLogin(client, adminPassword);
  let jwt = loginResult.jwt;

  if (loginResult.mustAcceptEULA) {
    jwt = await stepEula(client, jwt);
  } else {
    log("bootstrap/eula", "EULA already accepted — skipping");
  }

  if (loginResult.mustChangePassword) {
    jwt = await stepPassword(client, jwt, adminPassword);
  } else {
    log("bootstrap/password", "password already set — skipping");
  }

  const apiToken = await stepApiKey(client, jwt, apiKeyName);

  log("bootstrap", "auth bootstrap complete", { apiKeyName });
  return { apiToken, apiKeyName };
}

async function stepLogin(client: LEClient, configuredPassword: string): Promise<LoginResult> {
  return retry(
    async (attempt) => {
      log("bootstrap/login", `attempt ${attempt}`);

      const result =
        (await tryLogin(client, configuredPassword)) ?? (await tryLogin(client, DEFAULT_PASSWORD));

      if (result) {
        log("bootstrap/login", "logged in");
        return result;
      }
      throw new Error("login failed with both configured and default passwords");
    },
    { maxAttempts: 6, initialDelayMs: 1_000, maxDelayMs: 10_000, label: "bootstrap/login" },
  );
}

async function tryLogin(client: LEClient, password: string): Promise<LoginResult | null> {
  const { status, data } = await client.post<LoginResponse>("/auth/v2/login", {
    username: DEFAULT_USERNAME,
    password,
  });
  if (status === 200 && data?.jwtAccess) {
    return {
      jwt: data.jwtAccess,
      mustAcceptEULA: data.mustAcceptEULA ?? false,
      mustChangePassword: data.mustChangePassword ?? false,
    };
  }
  return null;
}

async function stepEula(client: LEClient, jwt: string): Promise<string> {
  return retry(
    async () => {
      const { status, data, raw } = await client.put<LoginResponse>(
        "/auth/v2/eula",
        { agree: true, version: "1.0" },
        bearerAuth(jwt),
      );

      if (status === 200 && data?.jwtAccess) {
        log("bootstrap/eula", "EULA accepted");
        return data.jwtAccess;
      }

      const detail = data?.msg ?? raw;
      throw new Error(`EULA acceptance failed: status=${status}${detail ? ` — ${detail}` : ""}`);
    },
    { maxAttempts: 5, initialDelayMs: 3_000, maxDelayMs: 10_000, label: "bootstrap/eula" },
  );
}

async function stepPassword(
  client: LEClient,
  jwt: string,
  configuredPassword: string,
): Promise<string> {
  if (configuredPassword === DEFAULT_PASSWORD) {
    throw new FatalError(
      "LE_ADMIN_PASSWORD must differ from the default. " +
        "Requires: uppercase, lowercase, digit, and special character.",
    );
  }

  return retry(
    async () => {
      const { status, data, raw } = await client.put<{
        jwtAccess?: string;
        mustChangePassword?: boolean;
        msg?: string;
      }>(
        "/auth/v2/password",
        { currentPassword: DEFAULT_PASSWORD, newPassword: configuredPassword },
        bearerAuth(jwt),
      );

      if (status === 200 && data?.jwtAccess && data.mustChangePassword === false) {
        log("bootstrap/password", "password changed");
        return data.jwtAccess;
      }

      if (status === 400 && data?.msg?.includes("weak password")) {
        throw new FatalError(
          "LE rejected password as weak. Requires: uppercase, lowercase, digit, and special character.",
        );
      }

      if (data?.msg?.includes("current password mismatch")) {
        const result = await tryLogin(client, configuredPassword);
        if (result) {
          log("bootstrap/password", "password already changed — verified via re-login");
          return result.jwt;
        }
      }

      const detail = data?.msg ?? raw;
      throw new Error(
        `password change could not be verified: status=${status}${detail ? ` — ${detail}` : ""}`,
      );
    },
    { maxAttempts: 3, initialDelayMs: 3_000, maxDelayMs: 10_000, label: "bootstrap/password" },
  );
}

async function stepApiKey(client: LEClient, jwt: string, apiKeyName: string): Promise<string> {
  const auth = bearerAuth(jwt);

  return retry(
    async () => {
      const { status, data, raw } = await client.post<{
        value?: string;
        msg?: string;
      }>("/auth/v2/apikeys", { name: apiKeyName }, auth);

      let value: string | undefined;

      if (status === 200 && data?.value) {
        value = data.value;
        log("bootstrap/apikey", `API key "${apiKeyName}" created`);
      } else if ((status === 400 && data?.msg?.includes("already exists")) || status === 409) {
        log("bootstrap/apikey", `API key "${apiKeyName}" already exists — looking up value`);
        value = (await findApiKeyValue(client, auth, apiKeyName)) ?? undefined;
        if (!value) {
          throw new Error(`API key "${apiKeyName}" exists but could not retrieve its value`);
        }
      } else {
        const detail = data?.msg ?? raw;
        throw new Error(`API key creation failed: status=${status}${detail ? ` — ${detail}` : ""}`);
      }

      await waitForApiKeyVerification(client, value, apiKeyName);

      log("bootstrap/apikey", `API key "${apiKeyName}" verified`);
      return value;
    },
    { maxAttempts: 3, initialDelayMs: 3_000, maxDelayMs: 10_000, label: "bootstrap/apikey" },
  );
}

/**
 * List API keys via raw text GET — LE may not return a JSON content-type
 * on this endpoint, so we parse manually.
 */
async function findApiKeyValue(
  client: LEClient,
  auth: string,
  name: string,
): Promise<string | null> {
  const { text } = await client.getRaw("/auth/v2/apikeys", auth);
  try {
    const keys = JSON.parse(text) as Array<{ name: string; value: string }>;
    if (!Array.isArray(keys)) return null;
    return keys.find((k) => k.name === name)?.value ?? null;
  } catch {
    log("bootstrap/apikey", "failed to parse apikeys response (non-JSON)");
    return null;
  }
}

async function verifyApiKey(client: LEClient, apiToken: string): Promise<boolean> {
  try {
    return (
      (await client.gql("/devicehub/v2", `query { __typename }`, undefined, basicAuth(apiToken)))
        .status === 200
    );
  } catch {
    return false;
  }
}

async function waitForApiKeyVerification(
  client: LEClient,
  apiToken: string,
  apiKeyName: string,
): Promise<void> {
  await poll(async () => ((await verifyApiKey(client, apiToken)) ? true : null), {
    intervalMs: 500,
    timeoutMs: 10_000,
    label: `bootstrap/apikey/verify/${apiKeyName}`,
  });
}
