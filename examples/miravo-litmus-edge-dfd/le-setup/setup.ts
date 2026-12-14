import { ensureDevicesRunning } from "./device-activation.js";
import { basicAuth, LEClient } from "./http.js";
import {
  bindDetroitIdentity,
  bundledTarget,
  bundledToken,
  type DetroitExport,
  loadPlantIdentity,
  withSetupLock,
} from "./identity.js";
import { bootstrapAuth } from "./le-bootstrap.js";
import { waitForLE } from "./le-readiness.js";
import { importTemplate } from "./le-template.js";
import { waitForEdgeHistory, waitForPlant, waitForPostgresHistory } from "./observations.js";
import { log, retry } from "./retry.js";

interface Config {
  leHost: string;
  lePort: string;
  leAdminPassword: string;
  leApiKeyName: string;
  templatePath: string;
  licenseKey?: string;
  tsdbUser: string;
  tsdbPassword: string;
  plantEventsPassword: string;
  readerPassword: string;
}

const LICENSE_KEY_RE = /^\d{4}-\d{4}-\d{4}-\d{4}$/;

function loadConfig(): Config {
  return {
    leHost: process.env["LE_HOST"] || "litmus-edge",
    lePort: process.env["LE_PORT"] || "443",
    leAdminPassword: process.env["LE_ADMIN_PASSWORD"] || "",
    leApiKeyName: process.env["LE_API_KEY_NAME"] || "miravo-demo",
    templatePath: process.env["LE_TEMPLATE_PATH"] || "/data/le-template.json",
    licenseKey: process.env["LITMUS_EDGE_LICENSE_KEY"] || undefined,
    tsdbUser: process.env["LE_TSDB_USER"] || "grafana",
    tsdbPassword: process.env["LE_TSDB_PASSWORD"] || "",
    plantEventsPassword: process.env["PLANT_EVENTS_PASSWORD"] || "",
    readerPassword: process.env["POSTGRES_READER_PASSWORD"] || "",
  };
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    log("setup", `received ${sig} — shutting down`);
    // POSIX: 128 + signal number (SIGTERM=15, SIGINT=2)
    process.exit(sig === "SIGTERM" ? 143 : 130);
  });
}

async function main(): Promise<void> {
  const startTime = Date.now();
  log("setup", "le-setup starting");

  const config = loadConfig();
  const baseUrl = bundledTarget(config.leHost, config.lePort);
  if (Bun.env.LE_ACCEPT_EULA !== "Y")
    throw new Error("Bundled bootstrap requires prior EULA approval. Check LE_ACCEPT_EULA.");

  log("setup", "configuration loaded", {
    baseUrl,
    apiKeyName: config.leApiKeyName,
    templatePath: config.templatePath,
  });

  if (!config.leAdminPassword) throw new Error("LE_ADMIN_PASSWORD is required");
  if (!config.tsdbPassword)
    throw new Error(
      "LE_TSDB_PASSWORD is required. Set it to the password Grafana uses to read the Edge's time-series database.",
    );
  if (!config.readerPassword)
    throw new Error("Set POSTGRES_READER_PASSWORD to the acme_reader password used by Grafana.");
  if (!config.plantEventsPassword)
    throw new Error(
      "PLANT_EVENTS_PASSWORD is required. Set it to the PostgreSQL password the Integration connectors write plant events with.",
    );

  if (config.licenseKey && !LICENSE_KEY_RE.test(config.licenseKey))
    throw new Error(
      `LITMUS_EDGE_LICENSE_KEY format invalid — expected NNNN-NNNN-NNNN-NNNN (digits only)`,
    );

  const templateFile = Bun.file(config.templatePath);
  if (!(await templateFile.exists()))
    throw new Error(`template file not found: ${config.templatePath}`);

  const project = Bun.env.DETROIT_PROJECT ?? "";
  const identity = await loadPlantIdentity(project);
  const source = (await templateFile.json()) as DetroitExport & Record<string, unknown>;
  const template = bindDetroitIdentity(source, identity);

  const client = new LEClient({ baseUrl, timeoutMs: 90_000 });

  await waitForLE(client);

  const apiToken = await bundledToken(
    project,
    identity,
    async () => (await bootstrapAuth(client, config.leAdminPassword, config.leApiKeyName)).apiToken,
  );
  const resuming = await Bun.file("/data/detroit-template-v1").exists();
  if (config.licenseKey && !resuming) {
    await activateLicense(client, apiToken, config.licenseKey);
  }

  await Promise.all([
    waitForAnalyticsService(client, apiToken),
    waitForStatsService(client, apiToken),
  ]);

  await waitForPlant(template);
  const { devices, groupsReady } = await importTemplate(
    client,
    apiToken,
    template,
    identity,
    config.plantEventsPassword,
    project,
  );
  if (config.licenseKey && resuming) await activateLicense(client, apiToken, config.licenseKey);
  await waitForPlant(template);
  const devicesStarted = await ensureDevicesRunning(client, apiToken, devices);

  const activatedAt = Date.now();
  await ensureTsdbReader(client, apiToken, config.tsdbUser, config.tsdbPassword);
  await waitForEdgeHistory(config.tsdbUser, config.tsdbPassword);
  await waitForPostgresHistory(config.readerPassword, activatedAt);

  try {
    await Bun.write("/data/.env", `EDGE_API_TOKEN=${apiToken}\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`failed to write /data/.env — check the bootstrap volume mount (${msg})`);
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log("setup", "le-setup complete", {
    elapsed_s: elapsed,
    api_key: config.leApiKeyName,
    devices_started: devicesStarted,
    analytics_groups: groupsReady,
  });
}

/**
 * Activate a Litmus Edge license key via online activation.
 *
 * Idempotent: skips activation if a license with status OK is already present.
 * Activation failure is non-fatal — logs a warning and lets setup continue so
 * the demo can run on the built-in trial license if the key is temporarily
 * unreachable (e.g., air-gapped network).
 */
async function activateLicense(client: LEClient, apiToken: string, key: string): Promise<void> {
  const auth = basicAuth(apiToken);

  const licenses = await client.get<Array<{ key?: string; status?: string }>>(
    "/lic/v2/licenses",
    auth,
  );
  if (licenses.status !== 200 || !Array.isArray(licenses.data))
    throw new Error(
      "Cannot confirm active licenses. Check Edge license permissions before retrying.",
    );
  const alreadyActive = licenses.data.some((l) => l.status === "OK");
  if (alreadyActive) {
    log("license", "license already active — skipping activation");
    return;
  }

  log("license", "activating license key");
  const { status, data } = await client.post<{ error?: { Msg?: string; MsgCode?: string } }>(
    "/lic/v2/activation/online",
    { key },
    auth,
  );

  if (status === 200 && !data?.error) {
    log("license", "license activated successfully");
    return;
  }

  const errMsg = `status=${status}`;
  log("license", `WARNING: license activation failed — ${errMsg} (setup will continue)`);
}

/**
 * Wait for the analytics service to be business-logic ready before uploading
 * the template. DM silently skips analytics2 if analytics isn't ready yet —
 * /boot fires before analytics is fully up. Polling GetGroups (not __typename)
 * confirms analytics can serve real queries, not just HTTP health.
 */
async function waitForAnalyticsService(client: LEClient, apiToken: string): Promise<void> {
  const auth = basicAuth(apiToken);
  await retry(
    async () => {
      const { status, errors } = await client.gql(
        "/analytics/v3",
        "{ GetGroups }",
        undefined,
        auth,
      );
      if (status !== 200) throw new Error(`analytics service not ready (status=${status})`);
      if (errors?.length) throw new Error("Analytics not ready. Check GetGroups permissions.");
    },
    { maxAttempts: 15, initialDelayMs: 2_000, maxDelayMs: 10_000, label: "analytics/service" },
  );
  log("analytics/service", "analytics service ready");
}

/**
 * Wait until the Stats service can answer a real API request before upload.
 * `/boot` flips ready before `/stats/*` is consistently available, and DM
 * template import fails fast with `Stats: rpc error: code = Unavailable`
 * when upload races that service startup.
 */
async function waitForStatsService(client: LEClient, apiToken: string): Promise<void> {
  const auth = basicAuth(apiToken);
  await retry(
    async () => {
      const { status, data } = await client.get<{ is_enabled?: boolean }>("/stats/tsdb", auth);
      if (status !== 200) {
        throw new Error(`stats service not ready (status=${status})`);
      }
      if (typeof data !== "object" || data === null || !("is_enabled" in data)) {
        throw new Error("stats service returned an unexpected payload");
      }
    },
    { maxAttempts: 15, initialDelayMs: 2_000, maxDelayMs: 10_000, label: "stats/service" },
  );
  log("stats/service", "stats service ready");
}

/**
 * Create the read-only time-series database user Grafana queries with, or
 * reconcile an existing one: reset its password to the configured one and grant
 * READ on tsdata. The Edge's InfluxDB holds both the device history (DataHub
 * storage) and the KPIs Analytics writes; DB users are separate from Edge
 * accounts. Idempotent.
 */
async function ensureTsdbReader(
  client: LEClient,
  apiToken: string,
  user: string,
  password: string,
): Promise<void> {
  const auth = basicAuth(apiToken);
  await retry(
    async () => {
      const { status, data } = await client.get<
        Array<{ name?: string; grants?: Array<{ database?: string; privileges?: string }> }>
      >("/stats/users", auth);
      if (status !== 200) throw new Error(`could not list database users (status=${status})`);
      const existing = (data ?? []).find((u) => u.name === user);
      if (!existing) {
        const created = await client.post(
          "/stats/users",
          { name: user, password, grants: [{ database: "tsdata", privileges: "READ" }] },
          auth,
        );
        if (created.status >= 300)
          throw new Error(`could not create database user ${user} (status=${created.status})`);
        return;
      }
      const reset = await client
        .put(
          `/stats/users/${encodeURIComponent(user)}/password?password=${encodeURIComponent(password)}`,
          undefined,
          auth,
        )
        .catch(() => {
          throw new Error("Database password update not confirmed. Check Stats service health.");
        });
      if (reset.status >= 300)
        throw new Error(
          `could not reset the password of database user ${user} (status=${reset.status})`,
        );
      const canRead = (existing.grants ?? []).some(
        (g) => g.database === "tsdata" && (g.privileges === "READ" || g.privileges === "ALL"),
      );
      if (canRead) return;
      const granted = await client.put(
        `/stats/users/${encodeURIComponent(user)}/grant_privileges`,
        { database: "tsdata", privileges: "READ" },
        auth,
      );
      if (granted.status >= 300)
        throw new Error(`could not grant READ on tsdata to ${user} (status=${granted.status})`);
    },
    { maxAttempts: 5, initialDelayMs: 2_000, maxDelayMs: 10_000, label: "tsdb/reader" },
  );
  log("tsdb/reader", `database user ${user} can read tsdata`);
}

setTimeout(() => {
  log(
    "setup",
    "FATAL: setup exceeded 10 minutes. Check the last logged phase and rerun le-setup after restoring service health.",
  );
  process.exit(1);
}, 600_000).unref();

withSetupLock(main).catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  log("setup", `FATAL: ${msg}`);
  process.exit(1);
});
