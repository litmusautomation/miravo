/**
 * Phase 3: Template import.
 *
 * Uploads the template via the Template V2 REST API (chunked upload session).
 * The upload response includes per-component status — no polling required.
 *
 * Miravo ownership markers are embedded in each device's `meta_tags` field by
 * `miravo le export template` and are preserved on import.
 *
 * Template preparation runs before every upload: PKI cert fields are stripped to prevent
 * OPC-UA driver hash collisions, and `driverName` placeholders are resolved to `driverId`
 * UUIDs (Miravo-generated templates use hardcoded IDs — the resolution is a no-op for them).
 *
 * Idempotency: "already exist" errors are treated as success; Device Hub connection failures
 * are non-fatal (LE auto-reconnects). FatalError is reserved for pre-import config problems
 * (bad driver name, missing file, wrong password).
 */

import { basicAuth, type LEClient } from "./http.js";
import { waitForPlant } from "./observations.js";
import { FatalError, log, retry } from "./retry.js";

interface UploadResult {
  status?: {
    components?: Array<{
      name: string;
      desc: string;
      status: "completed" | "failed";
      error?: string;
    }>;
  };
}

function isAlreadyExists(error?: string): boolean {
  const e = error?.toLowerCase() ?? "";
  return (
    e.includes("already exist") ||
    e.includes("already started") ||
    (e.includes("restore completed with errors") && e.includes("0 succeeded"))
  );
}

/**
 * PKI certificate paths embedded in exported templates are volume-specific.
 * On a fresh install the paths don't exist yet — LE regenerates them on first
 * connection, so this error is safe to ignore.
 */
function isPkiError(error?: string): boolean {
  return (error?.toLowerCase() ?? "").includes(
    "could not load certificate or private key from pki",
  );
}

export async function importTemplate(
  client: LEClient,
  apiToken: string,
  template: Record<string, unknown>,
  connectorPassword: string,
): Promise<void> {
  log("template", "phase 3: template import");
  const auth = basicAuth(apiToken);

  setConnectorPasswords(template, connectorPassword);

  const resolved = await resolveDriverGroups(client, auth, template);
  const templateData = new TextEncoder().encode(resolved);

  await retry(
    async (attempt) => {
      log("template", `import attempt ${attempt}`);
      try {
        await waitForPlant(template);
      } catch (error) {
        throw new FatalError(`Detroit activation blocked. Check Miravo and mqtt logs: ${error}`);
      }
      await clearSessions(client, auth);
      const sessionId = await createSession(client, auth, templateData.length);
      const result = await upload(client, auth, sessionId, templateData);
      checkComponents(result);
    },
    { maxAttempts: 5, initialDelayMs: 10_000, maxDelayMs: 20_000, label: "template/import" },
  );
}

/**
 * Exported templates mask Integration connector passwords as "***". Fill them
 * in with the event store's password so the connectors can log in.
 */
function setConnectorPasswords(template: Record<string, unknown>, password: string): void {
  const instances =
    (template.cc as { instances?: Array<{ config?: string }> } | undefined)?.instances ?? [];
  if (instances.length === 0)
    throw new FatalError(
      "template has no Integration connectors, so plant events would never reach PostgreSQL. Re-export the template with the downtime and correlation connectors selected.",
    );
  let filled = 0;
  for (const instance of instances) {
    if (!instance.config) continue;
    const config = JSON.parse(instance.config) as Record<string, unknown>;
    if (config["password"] !== "***") continue;
    config["password"] = password;
    instance.config = JSON.stringify(config);
    filled++;
  }
  if (filled > 0) log("template/connectors", `set the password on ${filled} connector(s)`);
}

const LIST_DRIVER_GROUPS = `{ ListDriverGroups(input: {}) { ID Name Drivers { ID Name } } }`;

interface DriverGroup {
  ID: string;
  Name: string;
  Drivers: Array<{ ID: string; Name: string }> | null;
}

/**
 * Prepare device data for import: strip PKI cert fields to prevent OPC-UA driver
 * hash collisions, then replace `driverName` placeholders with resolved `driverId` UUIDs.
 */
async function resolveDriverGroups(
  client: LEClient,
  auth: string,
  template: Record<string, unknown>,
): Promise<string> {
  // LE DM service rejects unknown top-level fields present in exported templates
  for (const field of ["version", "access", "sysinfo"]) {
    delete template[field];
  }

  const devs = (template.devicehub as Record<string, unknown>)?.Devs as
    | Array<Record<string, unknown>>
    | undefined;

  // Strip PKI cert fields from every OPC-UA device before import.
  // Exported templates embed a single shared SessionCertificate/SessionPrivateKey across
  // all OPC-UA devices. On import, LE hashes the cert to derive a PKI directory path —
  // identical certs collide on the same directory. When 10+ devices race to write into the
  // same directory, ~3 lose with "Could not load certificate or private key from PKI" and
  // never connect. Removing these fields lets LE generate a unique cert per device, giving
  // each device its own PKI directory. SecurityMode=None (anonymous) does not require a
  // client certificate.
  if (devs) {
    let stripped = 0;
    for (const d of devs) {
      const settings = (d["Dev"] as Record<string, unknown> | undefined)?.["settings"] as
        | Record<string, unknown>
        | undefined;
      if (!settings) continue;
      if ("SessionCertificate" in settings || "SessionPrivateKey" in settings) {
        delete settings["SessionCertificate"];
        delete settings["SessionPrivateKey"];
        stripped++;
      }
    }
    if (stripped > 0) log("template/drivers", `stripped PKI certs from ${stripped} device(s)`);
  }

  if (
    !devs ||
    devs.every((d) => !(d["Dev"] as Record<string, unknown> | undefined)?.["driverName"])
  ) {
    log("template/drivers", "no driverName placeholders found — skipping resolution");
    return JSON.stringify(template);
  }

  const { status, data } = await client.gql<{ ListDriverGroups: DriverGroup[] }>(
    "/devicehub/v2",
    LIST_DRIVER_GROUPS,
    undefined,
    auth,
  );
  if (status !== 200 || !data?.ListDriverGroups) {
    throw new FatalError(`failed to list driver groups (status=${status})`);
  }

  const nameToDriverId = new Map<string, string>();
  for (const group of data.ListDriverGroups) {
    for (const driver of group.Drivers ?? []) {
      nameToDriverId.set(driver.Name.toLowerCase(), driver.ID);
    }
  }

  let resolved = 0;
  for (const dev of devs) {
    const devInner = dev["Dev"] as Record<string, unknown> | undefined;
    if (!devInner) continue;
    const driverName = devInner["driverName"] as string | undefined;
    if (!driverName) continue;
    const driverId = nameToDriverId.get(driverName.toLowerCase());
    if (!driverId) {
      throw new FatalError(
        `driver "${driverName}" not found in LE. Available: ${[...nameToDriverId.keys()].join(", ")}`,
      );
    }
    devInner["driverId"] = driverId;
    delete devInner["driverName"];
    resolved++;
  }

  log("template/drivers", `resolved ${resolved} driver IDs`);
  return JSON.stringify(template);
}

async function clearSessions(client: LEClient, auth: string): Promise<void> {
  const { status, raw } = await client.delete("/dm/template/v2", auth);
  if (status >= 500) {
    throw new Error(`clearSessions: DELETE returned ${status}${raw ? ` — ${raw}` : ""}`);
  }
  log("template/clear", "stale upload sessions cleared");
}

async function createSession(client: LEClient, auth: string, size: number): Promise<string> {
  const { status, data, raw } = await client.post<{ id?: string }>(
    "/dm/template/v2",
    { size },
    auth,
  );
  if (status !== 200 || !data?.id) {
    throw new Error(`failed to create upload session: status=${status}${raw ? ` — ${raw}` : ""}`);
  }
  log("template/session", `upload session created: ${data.id}`);
  return data.id;
}

async function upload(
  client: LEClient,
  auth: string,
  sessionId: string,
  templateData: Uint8Array,
): Promise<UploadResult> {
  const { status, data } = await client.uploadMultipart(
    `/dm/template/v2/${sessionId}/resume`,
    templateData,
    "le-template.json",
    { "Upload-Length": String(templateData.length), "Upload-Offset": "0" },
    auth,
  );
  if (status < 200 || status >= 300) {
    const detail = typeof data === "string" ? data : JSON.stringify(data);
    throw new Error(`template upload failed: status=${status}${detail ? ` — ${detail}` : ""}`);
  }
  log("template/upload", `template uploaded (${templateData.length} bytes)`);
  return (data as UploadResult) ?? {};
}

function checkComponents(result: UploadResult): void {
  const components = result.status?.components ?? [];

  if (components.length === 0) {
    log("template/verify", "no component status in response — assuming success");
    return;
  }

  const failures: string[] = [];

  for (const c of components) {
    if (c.status === "completed" || isAlreadyExists(c.error) || isPkiError(c.error)) {
      log("template/verify", `${c.desc}: ok`);
    } else if (c.desc === "Device Hub") {
      // Connection failures at import time are expected — LE auto-reconnects once hosts are up.
      log(
        "template/verify",
        `${c.desc}: imported (${c.error ?? "connection error"} — LE will reconnect)`,
      );
    } else {
      log("template/verify", `${c.desc}: failed — ${c.error ?? "unknown error"}`);
      failures.push(`${c.desc}: ${c.error ?? "unknown error"}`);
    }
  }

  if (failures.length > 0) {
    throw new Error(`template import failed: ${failures.join("; ")}`);
  }

  log("template/verify", `all ${components.length} components verified`);
}
