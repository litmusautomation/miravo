import { basicAuth, LEClient } from "./http.js";
import { bindDetroitIdentity, type DetroitExport, loadPlantIdentity } from "./identity.js";
import { bootstrapAuth } from "./le-bootstrap.js";
import { waitForLE } from "./le-readiness.js";
import { importTemplate } from "./le-template.js";
import { waitForEdgeHistory, waitForPlant } from "./observations.js";
import { ownedResources } from "./ownership.js";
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
}

const LICENSE_KEY_RE = /^\d{4}-\d{4}-\d{4}-\d{4}$/;

const OPCUA_DRIVER_NAME = "OPC UA Client Advanced";
const START_BATCH_SIZE = 10;
const DEVICE_LOG_CONCURRENCY = 10;
const OPCUA_HEAL_ATTEMPTS = 5;
const OPCUA_HEAL_CYCLE_MS = 3_000;
const OPCUA_HEAL_CONCURRENCY = 5;
const OPCUA_STATE_SAMPLE_LIMIT = 3;
const OPCUA_CONNECT_POLL_MS = 1_000;
const OPCUA_CONNECT_TIMEOUT_MS = 8_000;

interface Analytics2 {
  Processors?: Array<{ ID: string; InputEvents?: string[] }>;
  Positions?: Array<{ ID: string; GroupName: string }>;
}

interface DriverGroup {
  ID: string;
  Name: string;
  Drivers: Array<{ ID: string; Name: string }> | null;
}

interface LEDeviceSummary {
  ID: string;
  Name: string;
  DriverID: string;
}

interface LERegisterSummary {
  ID: string;
}

function getFirstGraphQLError(errors?: Array<{ message: string }>): string | null {
  return errors && errors.length > 0 ? errors[0].message : null;
}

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
  const baseUrl = `https://${config.leHost}:${config.lePort}`;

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

  const identity = await loadPlantIdentity(Bun.env.DETROIT_PROJECT ?? "");
  const source = (await templateFile.json()) as DetroitExport & Record<string, unknown>;
  const template = bindDetroitIdentity(source, identity);
  const a2 = template.analytics2 as Analytics2 | undefined;

  const client = new LEClient({ baseUrl, timeoutMs: 90_000 });

  await waitForLE(client);

  const { apiToken } = await bootstrapAuth(client, config.leAdminPassword, config.leApiKeyName);

  if (config.licenseKey) {
    await activateLicense(client, apiToken, config.licenseKey);
  }

  await Promise.all([
    waitForAnalyticsService(client, apiToken),
    waitForStatsService(client, apiToken),
  ]);

  await ownedResources(client, apiToken, template, "before");
  await importTemplate(client, apiToken, template, config.plantEventsPassword);
  const devices = await retry(() => ownedResources(client, apiToken, template, "after"), {
    maxAttempts: 5,
    initialDelayMs: 1000,
    maxDelayMs: 5000,
    label: "ownership",
  });

  await waitForPlant(template);
  const [devicesStarted, groupsReady] = await Promise.all([
    ensureDevicesRunning(client, apiToken, devices),
    waitForAnalyticsGroups(client, apiToken, a2),
  ]);

  await releaseGroupLocks(client, apiToken, a2);

  await ensureTsdbReader(client, apiToken, config.tsdbUser, config.tsdbPassword);
  await waitForEdgeHistory(config.tsdbUser, config.tsdbPassword);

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

  const { data: existing } = await client.get<Array<{ key?: string; status?: string }>>(
    "/lic/v2/licenses",
    auth,
  );
  const alreadyActive = (existing ?? []).some((l) => l.status === "OK");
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

  const errMsg = data?.error?.Msg ?? `status=${status}`;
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
      const error = getFirstGraphQLError(errors);
      if (error) throw new Error(`analytics not ready: ${error}`);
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
      const { status, data, raw } = await client.get<{ is_enabled?: boolean }>("/stats/tsdb", auth);
      if (status !== 200) {
        throw new Error(`stats service not ready (status=${status}${raw ? ` — ${raw}` : ""})`);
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
          throw new Error(
            `could not create database user ${user} (status=${created.status} ${created.raw ?? ""})`,
          );
        return;
      }
      const reset = await client.put(
        `/stats/users/${encodeURIComponent(user)}/password?password=${encodeURIComponent(password)}`,
        undefined,
        auth,
      );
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

/**
 * Wait for the DM template import to finish processing analytics2.
 * DM processes analytics2 asynchronously — groups appear seconds after upload.
 * Returns the number of groups confirmed present.
 */
async function waitForAnalyticsGroups(
  client: LEClient,
  apiToken: string,
  a2: Analytics2 | undefined,
): Promise<number> {
  if (!a2?.Positions?.length) return 0;

  const auth = basicAuth(apiToken);
  const expected = new Set(a2.Positions.map((p) => p.GroupName));

  await retry(
    async () => {
      const { data } = await client.gql<{ GetGroups?: string[] }>(
        "/analytics/v3",
        "{ GetGroups }",
        undefined,
        auth,
      );
      const present = new Set(data?.GetGroups ?? []);
      const missing = [...expected].filter((g) => !present.has(g));
      if (missing.length > 0)
        throw new Error(`analytics groups not yet ready: ${missing.join(", ")}`);
      log("analytics", `all ${expected.size} groups ready`);
    },
    { maxAttempts: 12, initialDelayMs: 5_000, maxDelayMs: 15_000, label: "analytics/ready" },
  );

  return expected.size;
}

/**
 * Release the CHECKIN lock the DM analytics2 import places on every group.
 * CHECKOUT with Force:true releases the guest lock so the admin can edit in the UI.
 */
async function releaseGroupLocks(
  client: LEClient,
  apiToken: string,
  a2: Analytics2 | undefined,
): Promise<void> {
  if (!a2?.Positions?.length) return;

  const auth = basicAuth(apiToken);
  const groups = [...new Set(a2.Positions.map((p) => p.GroupName))];

  const results = await Promise.allSettled(
    groups.map((group) =>
      retry(
        async () => {
          const { errors } = await client.gql(
            "/analytics/v3",
            `mutation($i: SetGroupTopicsRequest!) { SetGroupLockStatus(input: $i) }`,
            { i: { Mode: "CHECKOUT", GroupName: group, Force: true } },
            auth,
          );
          const error = getFirstGraphQLError(errors);
          if (error) throw new Error(`CHECKOUT ${group}: ${error}`);
        },
        {
          maxAttempts: 3,
          initialDelayMs: 500,
          maxDelayMs: 2_000,
          label: `locks/checkout/${group}`,
        },
      ),
    ),
  );

  const failedGroups = groups.filter((_, i) => results[i].status === "rejected");
  if (failedGroups.length > 0) {
    log(
      "analytics/locks",
      `released ${groups.length - failedGroups.length}/${groups.length} group locks` +
        ` — could not unlock: ${failedGroups.join(", ")} (release manually in the UI)`,
    );
  } else {
    log("analytics/locks", `released all ${groups.length} group locks`);
  }
}

/**
 * Ensure every imported device is running, and every OPC UA device is also
 * connected, without bouncing healthy drivers.
 *
 * Template import already tries to start all devices. Most finish fine.
 * The only known startup race that needs a stop/start heal is OPC UA PKI
 * initialization, so we mirror the CLI apply logic here:
 * - probe every device
 * - plain StartDevices for stopped non-OPC UA devices
 * - Stop → wait → Start heal cycle for unhealthy OPC UA devices
 *
 * Returns the number of devices verified.
 */
async function ensureDevicesRunning(
  client: LEClient,
  apiToken: string,
  devices: LEDeviceSummary[],
): Promise<number> {
  const auth = basicAuth(apiToken);

  const opcuaDriverId = await resolveDriverIdByName(client, auth, OPCUA_DRIVER_NAME);
  const opcuaDevices =
    opcuaDriverId === null ? [] : devices.filter((device) => device.DriverID === opcuaDriverId);
  const opcuaProbeRegisterIds = new Map<string, string[]>();
  const verifiedMessage = `all ${devices.length} devices running; all ${opcuaDevices.length} OPC UA devices connected`;

  await retry(
    async () => {
      const stopped = await findStoppedDevices(client, auth, devices);
      if (stopped.length > 0) {
        const stoppedOpcua: LEDeviceSummary[] = [];
        const stoppedOther: LEDeviceSummary[] = [];
        for (const device of stopped) {
          if (device.DriverID === opcuaDriverId) {
            stoppedOpcua.push(device);
          } else {
            stoppedOther.push(device);
          }
        }

        if (stoppedOther.length > 0) {
          log(
            "devices",
            `starting ${stoppedOther.length} non-OPC UA device(s) still stopped after import`,
          );
          await startStoppedDevices(client, auth, stoppedOther, "devices/start");
        }

        if (stoppedOpcua.length > 0) {
          log(
            "devices",
            `healing ${stoppedOpcua.length} OPC UA device(s) still stopped after import`,
          );
          await healOpcuaDevices(client, auth, stoppedOpcua, opcuaProbeRegisterIds);
        }
      } else {
        const disconnectedOpcua = await findDisconnectedOpcuaDevices(
          client,
          auth,
          opcuaDevices,
          opcuaProbeRegisterIds,
        );
        if (disconnectedOpcua.length === 0) {
          log("devices/verify", verifiedMessage);
          return;
        }
        log(
          "devices",
          `healing ${disconnectedOpcua.length} OPC UA device(s) still disconnected after import`,
        );
        await healOpcuaDevices(client, auth, disconnectedOpcua, opcuaProbeRegisterIds);
      }

      const remaining = await findStoppedDevices(client, auth, devices);
      if (remaining.length > 0) {
        throw new Error(`${remaining.length} device(s) still not running`);
      }

      const remainingDisconnectedOpcua = await findDisconnectedOpcuaDevices(
        client,
        auth,
        opcuaDevices,
        opcuaProbeRegisterIds,
      );
      if (remainingDisconnectedOpcua.length > 0) {
        throw new Error(`${remainingDisconnectedOpcua.length} OPC UA device(s) still disconnected`);
      }

      log("devices/verify", verifiedMessage);
    },
    { maxAttempts: 5, initialDelayMs: 2_000, maxDelayMs: 8_000, label: "devices/verify" },
  );

  return devices.length;
}

async function startDevicesInParallel(
  client: LEClient,
  auth: string,
  ids: string[],
): Promise<Array<{ message: string }>> {
  const results = await Promise.all(
    chunkItems(ids, START_BATCH_SIZE).map((chunk) =>
      client.gql(
        "/devicehub/v2",
        `mutation($i: StartDevicesRequest!) { StartDevices(input: $i) }`,
        { i: { IDs: chunk } },
        auth,
      ),
    ),
  );
  return results.flatMap((result) => result.errors ?? []);
}

async function loadOpcuaProbeRegisterIds(
  client: LEClient,
  auth: string,
  device: LEDeviceSummary,
): Promise<string[]> {
  const { data, errors } = await client.gql<{
    ListRegisters?: { Registers?: LERegisterSummary[] };
  }>(
    "/devicehub/v2",
    `query($i: ListRegistersRequest!) {
      ListRegisters(input: $i) {
        Registers { ID }
      }
    }`,
    { i: { DeviceID: device.ID, Limit: OPCUA_STATE_SAMPLE_LIMIT } },
    auth,
  );
  const error = getFirstGraphQLError(errors);
  if (error) throw new Error(`ListRegisters (${device.Name}): ${error}`);
  return (data?.ListRegisters?.Registers ?? []).map((register) => register.ID);
}

async function resolveDriverIdByName(
  client: LEClient,
  auth: string,
  driverName: string,
): Promise<string | null> {
  const { data, errors } = await client.gql<{ ListDriverGroups: DriverGroup[] }>(
    "/devicehub/v2",
    "{ ListDriverGroups(input: {}) { ID Name Drivers { ID Name } } }",
    undefined,
    auth,
  );
  const error = getFirstGraphQLError(errors);
  if (error) throw new Error(`ListDriverGroups: ${error}`);

  for (const group of data?.ListDriverGroups ?? []) {
    for (const driver of group.Drivers ?? []) {
      if (driver.Name === driverName) return driver.ID;
    }
  }

  return null;
}

async function findStoppedDevices(
  client: LEClient,
  auth: string,
  devices: LEDeviceSummary[],
): Promise<LEDeviceSummary[]> {
  const stopped: LEDeviceSummary[] = [];

  for (const chunk of chunkItems(devices, DEVICE_LOG_CONCURRENCY)) {
    const results = await Promise.all(
      chunk.map((device) =>
        client.gql<{ DownloadDeviceLog: string | null }>(
          "/devicehub/v2",
          `query($i:DownloadDeviceLogRequest!){ DownloadDeviceLog(input:$i) }`,
          { i: { DevID: device.ID, ShowColorFormatting: false } },
          auth,
        ),
      ),
    );

    chunk.forEach((device, index) => {
      if (results[index].errors?.some((e) => /not found/i.test(e.message))) {
        stopped.push(device);
      }
    });
  }

  return stopped;
}

async function findDisconnectedOpcuaDevices(
  client: LEClient,
  auth: string,
  devices: LEDeviceSummary[],
  probeRegisterIdsByDevice: Map<string, string[]>,
): Promise<LEDeviceSummary[]> {
  const disconnected: LEDeviceSummary[] = [];

  for (const chunk of chunkItems(devices, OPCUA_HEAL_CONCURRENCY)) {
    const results = await Promise.all(
      chunk.map(async (device) => {
        const running = await isDeviceRunning(client, auth, device);
        const connected = running
          ? await isOpcuaDeviceConnected(client, auth, device, probeRegisterIdsByDevice)
          : false;
        return { device, running, connected };
      }),
    );

    for (const result of results) {
      if (result.running && !result.connected) disconnected.push(result.device);
    }
  }

  return disconnected;
}

async function isDeviceRunning(
  client: LEClient,
  auth: string,
  device: LEDeviceSummary,
): Promise<boolean> {
  const result = await client.gql<{ DownloadDeviceLog: string | null }>(
    "/devicehub/v2",
    `query($i:DownloadDeviceLogRequest!){ DownloadDeviceLog(input:$i) }`,
    { i: { DevID: device.ID, ShowColorFormatting: false } },
    auth,
  );
  return !result.errors?.some((error) => /not found/i.test(error.message));
}

async function isOpcuaDeviceConnected(
  client: LEClient,
  auth: string,
  device: LEDeviceSummary,
  probeRegisterIdsByDevice: Map<string, string[]>,
): Promise<boolean> {
  let probeRegisterIds = probeRegisterIdsByDevice.get(device.ID) ?? [];
  if (probeRegisterIds.length === 0) {
    probeRegisterIds = await loadOpcuaProbeRegisterIds(client, auth, device);
    probeRegisterIdsByDevice.set(device.ID, probeRegisterIds);
  }
  if (probeRegisterIds.length === 0) return false;

  const readStates = async (registerIds: string[]): Promise<boolean> => {
    const { data, errors } = await client.gql<{
      RegistersStates?: Array<{ ID: string; State: "Unknown" | "OK" | "Failed" }>;
    }>(
      "/devicehub/v2",
      `query($i: RegistersStatesRequest!) {
        RegistersStates(input: $i) { ID State }
      }`,
      { i: { DeviceID: device.ID, IDs: registerIds } },
      auth,
    );
    const error = getFirstGraphQLError(errors);
    if (error) throw new Error(error);
    return (data?.RegistersStates ?? []).some((register) => register.State === "OK");
  };

  try {
    return await readStates(probeRegisterIds);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/not found/i.test(message)) throw err;

    const refreshedProbeRegisterIds = await loadOpcuaProbeRegisterIds(client, auth, device);
    probeRegisterIdsByDevice.set(device.ID, refreshedProbeRegisterIds);
    if (refreshedProbeRegisterIds.length === 0) return false;
    return readStates(refreshedProbeRegisterIds);
  }
}

async function startStoppedDevices(
  client: LEClient,
  auth: string,
  devices: LEDeviceSummary[],
  label: string,
): Promise<void> {
  const errors = await startDevicesInParallel(
    client,
    auth,
    devices.map((device) => device.ID),
  );
  const real = errors.filter((error) => !/already started/i.test(error.message));
  const first = getFirstGraphQLError(real);
  if (first) throw new Error(`${label}: ${first}`);
}

async function healOpcuaDevices(
  client: LEClient,
  auth: string,
  devices: LEDeviceSummary[],
  probeRegisterIdsByDevice: Map<string, string[]>,
): Promise<void> {
  for (const chunk of chunkItems(devices, OPCUA_HEAL_CONCURRENCY)) {
    await Promise.all(
      chunk.map((device) => healOpcuaDevice(client, auth, device, probeRegisterIdsByDevice)),
    );
  }
}

async function healOpcuaDevice(
  client: LEClient,
  auth: string,
  device: LEDeviceSummary,
  probeRegisterIdsByDevice: Map<string, string[]>,
): Promise<void> {
  let lastStatus = "";

  for (let attempt = 1; attempt <= OPCUA_HEAL_ATTEMPTS; attempt++) {
    try {
      const result = await client.gql(
        "/devicehub/v2",
        `mutation($i: StopDevicesRequest!) { StopDevices(input: $i) }`,
        { i: { IDs: [device.ID] } },
        auth,
      );
      const error = getFirstGraphQLError(result.errors);
      if (error && !/already stopped|not started|not running|not found/i.test(error)) {
        throw new Error(error);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/already stopped|not started|not running|not found/i.test(message)) throw err;
    }

    await Bun.sleep(OPCUA_HEAL_CYCLE_MS);

    try {
      await startStoppedDevices(client, auth, [device], `StartDevices (${device.Name})`);
    } catch (err) {
      lastStatus = err instanceof Error ? err.message : String(err);
    }

    try {
      await pollOpcuaDeviceConnected(client, auth, device, probeRegisterIdsByDevice);
      return;
    } catch (err) {
      lastStatus = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(
    `OPC UA device "${device.Name}" stayed unhealthy after ${OPCUA_HEAL_ATTEMPTS} heal attempts: ${lastStatus || "unknown error"}`,
  );
}

async function pollOpcuaDeviceConnected(
  client: LEClient,
  auth: string,
  device: LEDeviceSummary,
  probeRegisterIdsByDevice: Map<string, string[]>,
): Promise<void> {
  const deadline = Date.now() + OPCUA_CONNECT_TIMEOUT_MS;

  for (;;) {
    const running = await isDeviceRunning(client, auth, device);
    if (running) {
      const connected = await isOpcuaDeviceConnected(
        client,
        auth,
        device,
        probeRegisterIdsByDevice,
      );
      if (connected) return;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await Bun.sleep(Math.min(OPCUA_CONNECT_POLL_MS, remaining));
  }

  throw new Error(`device "${device.Name}" did not reach connected state`);
}

function chunkItems<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

setTimeout(() => {
  log(
    "setup",
    "FATAL: setup exceeded 10 minutes. Check the last logged phase and rerun le-setup after restoring service health.",
  );
  process.exit(1);
}, 600_000).unref();

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  log("setup", `FATAL: ${msg}`);
  if (err instanceof Error && err.stack) {
    console.error(err.stack);
  }
  process.exit(1);
});
