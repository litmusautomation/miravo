import { closeSync, fsyncSync, openSync, writeFileSync } from "node:fs";
import { basicAuth, type LEClient } from "./http.js";
import type { DetroitExport } from "./identity.js";
import { analyticsGroups, ownedResources } from "./ownership.js";
import { FatalError, log, retry } from "./retry.js";

interface Connector {
  id: string;
  config: string;
  enabled: boolean;
  providerId: string;
  topics: { enabled: boolean; isLocalToRemote: boolean; localName: string; remoteName: string }[];
}

interface Component {
  name: string;
  status: string;
  error?: string;
}

const recovery =
  "Check the Edge import report and both PostgreSQL connectors. Restore matching volumes or use a fresh bundled project (-p NAME). Do not delete the receipt or replay the upload.";

function prepareUpload(template: DetroitExport & Record<string, unknown>, password: string) {
  const copy = structuredClone(template);
  for (const field of ["version", "access", "sysinfo"]) delete copy[field];
  for (const { Dev } of copy.devicehub.Devs) {
    const device = Dev as typeof Dev & {
      driverId: string;
      stopped: boolean;
      settings: Record<string, string>;
    };
    if (!device.driverId || device.stopped !== true || !device.settings)
      throw new FatalError(
        "Restore the bundled export with stopped devices and resolved driver IDs.",
      );
    delete device.settings.SessionCertificate;
    delete device.settings.SessionPrivateKey;
  }
  const connectors = (copy.cc as { instances?: Connector[] })?.instances;
  const invalid = new FatalError(
    "Restore the two enabled Detroit PostgreSQL routes with masked passwords and set PLANT_EVENTS_PASSWORD.",
  );
  if (!password || connectors?.length !== 2 || new Set(connectors.map((c) => c.id)).size !== 2)
    throw invalid;
  const routes = new Set(["downtime", "correlation"]);
  for (const connector of connectors) {
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(connector.config);
    } catch {
      throw invalid;
    }
    const topic = connector.topics?.[0];
    const route = topic?.localName?.split(".").at(-1);
    if (
      !connector.id ||
      connector.enabled !== true ||
      connector.providerId !== "postgresql" ||
      connector.topics?.length !== 1 ||
      topic?.enabled !== true ||
      topic.isLocalToRemote !== true ||
      !route ||
      !routes.delete(route) ||
      topic.localName !== `acme.detroit.events.${route}` ||
      topic.remoteName !== `${route}_events` ||
      config?.table !== topic.remoteName ||
      config.hostname !== "postgresql" ||
      config.port !== 5432 ||
      config.database !== "acme" ||
      config.username !== "acme" ||
      config.password !== "***"
    )
      throw invalid;
    connector.config = JSON.stringify({ ...config, password });
  }
  return new TextEncoder().encode(JSON.stringify(copy));
}

function checkComponents(data: unknown) {
  const components = (data as { status?: { components?: Component[] } } | null)?.status?.components;
  if (
    !Array.isArray(components) ||
    components.some((c) => !c?.name || c.status !== "completed" || c.error) ||
    [
      ["cc", "Cloud Connectors"],
      ["analytics2", "Analytics"],
      ["devicehub", "Device Hub"],
      ["dtwin", "Digital Twins"],
      ["stats", "Stats"],
    ].some((names) => components.filter((c) => names.includes(c.name)).length !== 1)
  ) {
    throw new FatalError(`Incomplete template or Integration component report. ${recovery}`);
  }
}

async function upload(client: LEClient, auth: string, bytes: Uint8Array) {
  const session = await client.post<{ id?: string }>(
    "/dm/template/v2",
    { size: bytes.length },
    auth,
  );
  const id = session.data?.id;
  if (session.status !== 200 || typeof id !== "string" || !/^[\w-]+$/.test(id))
    throw new FatalError(`Upload session not confirmed (${session.status}). ${recovery}`);
  const result = await client.uploadMultipart(
    `/dm/template/v2/${id}/resume`,
    bytes,
    "le-template.json",
    { "Upload-Length": String(bytes.length), "Upload-Offset": "0" },
    auth,
  );
  if (result.status < 200 || result.status >= 300)
    throw new FatalError(`Import not confirmed (${result.status}). ${recovery}`);
  checkComponents(result.data);
}

const analyticsRecovery = `Analytics checkout not confirmed. Inspect all six workspace locks in the Edge UI and release import locks manually. ${recovery}`;

async function verifyGroups(
  client: LEClient,
  apiToken: string,
  groups: Set<string>,
  uploaded: boolean,
) {
  const auth = basicAuth(apiToken);
  await retry(
    async () => {
      const { data, status, errors } = await client.gql<{ GetGroups: string[] }>(
        "/analytics/v3",
        "{ GetGroups }",
        undefined,
        auth,
      );
      const present = data?.GetGroups;
      if (
        status !== 200 ||
        errors?.length ||
        !Array.isArray(present) ||
        [...groups].some((group) => present.filter((name) => name === group).length !== 1)
      ) {
        throw new Error(
          "Cannot confirm all six Analytics groups. Check the import report and GetGroups permissions.",
        );
      }
    },
    { maxAttempts: 12, initialDelayMs: 5000, maxDelayMs: 15000, label: "analytics/ready" },
  );
  if (!uploaded) return;
  // DM places a guest CHECKIN lock on each newly imported workspace.
  for (const group of groups) {
    const { status, errors, data } = await client.gql<{ SetGroupLockStatus: unknown }>(
      "/analytics/v3",
      `mutation($i: SetGroupTopicsRequest!) { SetGroupLockStatus(input: $i) }`,
      { i: { Mode: "CHECKOUT", GroupName: group, Force: true } },
      auth,
    );
    if (status !== 200 || errors?.length || !data?.SetGroupLockStatus)
      throw new FatalError(analyticsRecovery);
  }
}

/** Integration creates duplicate connectors on replay. Never remove an uncertain attempt. */
export async function importTemplate(
  client: LEClient,
  apiToken: string,
  template: DetroitExport & Record<string, unknown>,
  connectorPassword: string,
  project: string,
  home = "/data",
) {
  const groups = analyticsGroups(template);
  async function verify(uploaded: boolean) {
    const devices = await retry(() => ownedResources(client, apiToken, template, "after"), {
      maxAttempts: 5,
      initialDelayMs: 1000,
      maxDelayMs: 5000,
      label: "ownership",
    });
    try {
      await verifyGroups(client, apiToken, groups, uploaded);
    } catch {
      throw new FatalError(
        uploaded ? analyticsRecovery : `Cannot confirm Analytics workspaces. ${recovery}`,
      );
    }
    return { devices, uploaded, groupsReady: groups.size };
  }
  const bytes = prepareUpload(template, connectorPassword);
  const receipt = Bun.file(`${home}/detroit-template-v1`);
  const digest = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([project, template]))
    .digest("hex");
  if (await receipt.exists()) {
    const saved = await receipt.text();
    if (saved === `${digest}\nuploaded\n` || saved === `${digest}\ncompleted\n`)
      throw new FatalError(analyticsRecovery);
    if (saved !== `${digest}\nuploaded\nanalytics-ready\n`)
      throw new FatalError(`Interrupted import or changed Detroit identity/template. ${recovery}`);
    log("template", "Upload already confirmed; verifying active Edge resources without replay");
    return verify(false);
  }
  if (await Bun.file(`${home}/.env`).exists())
    throw new FatalError(`Missing import receipt for initialized project. ${recovery}`);
  await ownedResources(client, apiToken, template, "before");
  let fd: number;
  try {
    fd = openSync(`${home}/detroit-template-v1`, "wx", 0o600);
  } catch {
    throw new FatalError(
      `Cannot reserve import. Check for another setup and a writable bootstrap volume. ${recovery}`,
    );
  }
  try {
    writeFileSync(fd, `${digest}\n`);
    fsyncSync(fd);
    const directory = openSync(home, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
    await upload(client, basicAuth(apiToken), bytes);
    writeFileSync(fd, "uploaded\n");
    fsyncSync(fd);
    const result = await verify(true);
    writeFileSync(fd, "analytics-ready\n");
    fsyncSync(fd);
    return result;
  } catch (error) {
    if (error instanceof FatalError) throw error;
    throw new FatalError(`Import outcome uncertain. ${recovery}`);
  } finally {
    closeSync(fd);
  }
}
