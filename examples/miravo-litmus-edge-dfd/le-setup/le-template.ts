import { closeSync, fsyncSync, openSync, writeFileSync } from "node:fs";
import { historyConnectors } from "./history.js";
import { basicAuth, type LEClient } from "./http.js";
import { type DetroitExport, fitDetroitNameplates, validateRuntimeId } from "./identity.js";
import { analyticsGroups, ownedResources, verifyPublishers } from "./ownership.js";
import { FatalError, log, retry } from "./retry.js";

interface Component {
  name: string;
  status: string;
  error?: string;
}

const recovery =
  "Check the Edge import report and all 16 PostgreSQL connectors. Restore matching volumes or use a fresh bundled project (-p NAME). Do not delete the receipt or replay the upload.";

function prepareUpload(template: DetroitExport & Record<string, unknown>, password: string) {
  const copy = structuredClone(template);
  fitDetroitNameplates(copy.dtwin.instances);
  for (const field of ["version", "access", "sysinfo"]) delete copy[field];
  for (const { Dev: device } of copy.devicehub.Devs) {
    if (!device.driverId || device.stopped !== true || !device.settings)
      throw new FatalError(
        "Restore the bundled export with stopped devices and resolved driver IDs.",
      );
    delete device.settings.SessionCertificate;
    delete device.settings.SessionPrivateKey;
  }
  if (!password.trim() || password.trim() === "***")
    throw new FatalError("Set PLANT_EVENTS_PASSWORD to the project database password.");
  for (const connector of copy.cc.instances) {
    const config = JSON.parse(connector.config);
    connector.config = JSON.stringify({ ...config, password });
  }
  return copy;
}

function checkComponents(data: unknown) {
  const components = (data as { status?: { components?: Component[] } } | null)?.status?.components;
  if (
    !Array.isArray(components) ||
    components.some((c) => !c?.name || c.status !== "completed" || c.error) ||
    [
      ["cc", "Cloud Connectors", "loopedge-cc"],
      ["analytics2", "Analytics", "loopedge-analytics2"],
      ["devicehub", "Device Hub", "loopedge-devicehub"],
      ["dtwin", "Digital Twins", "loopedge-dt"],
      ["stats", "Stats", "loopedge-stats"],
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
  workspaces: DetroitExport["analytics2"]["Workspaces"],
  pending: { fd: number; attempted: Set<number> } | undefined,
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
  await retry(() => verifyPublishers(client, auth, workspaces), {
    maxAttempts: 5,
    initialDelayMs: 1000,
    maxDelayMs: 5000,
    label: "analytics/publishers",
  });
  if (!pending) return;
  async function locked(group: string) {
    const { status, errors, data } = await client.gql<{
      GetGroupLockStatus: { GroupName: string; LockedBy: string } | null;
    }>(
      "/analytics/v3",
      "query($input: String!) { GetGroupLockStatus(input: $input) { GroupName LockedBy } }",
      { input: group },
      auth,
    );
    if (status !== 200 || errors?.length) throw new FatalError(analyticsRecovery);
    const lock = data?.GetGroupLockStatus;
    if (lock === null || (lock?.GroupName === group && lock.LockedBy === "")) return false;
    if (lock?.GroupName !== group || lock.LockedBy !== "guest")
      throw new FatalError(analyticsRecovery);
    return true;
  }
  for (const [index, group] of [...groups].entries()) {
    if (!(await locked(group))) continue;
    if (pending.attempted.has(index)) throw new FatalError(analyticsRecovery);
    record(pending.fd, `checkout:${index}`);
    const { status, errors, data } = await client.gql<{ SetGroupLockStatus: unknown }>(
      "/analytics/v3",
      `mutation($i: SetGroupTopicsRequest!) { SetGroupLockStatus(input: $i) }`,
      { i: { Mode: "CHECKOUT", GroupName: group } },
      auth,
    );
    if (
      status !== 200 ||
      errors?.length ||
      data?.SetGroupLockStatus === undefined ||
      data.SetGroupLockStatus === false ||
      (await locked(group))
    )
      throw new FatalError(analyticsRecovery);
  }
}

function record(fd: number, line: string) {
  writeFileSync(fd, `${line}\n`);
  fsyncSync(fd);
}

/** Integration creates duplicate connectors on replay. Never remove an uncertain attempt. */
export async function importTemplate(
  client: LEClient,
  apiToken: string,
  source: DetroitExport & Record<string, unknown>,
  identity: string,
  connectorPassword: string,
  project: string,
  home = "/data",
) {
  validateRuntimeId(identity);
  const groups = analyticsGroups(source);
  const instances = [...source.cc.instances, ...historyConnectors(source, identity)];
  const masked = { ...source, cc: { ...source.cc, instances } };
  const template = prepareUpload(masked, connectorPassword);
  const policy = { maxAttempts: 5, initialDelayMs: 1000, maxDelayMs: 5000, label: "ownership" };
  async function verify(uploaded: boolean, pending?: { fd: number; attempted: Set<number> }) {
    const devices = await retry(() => ownedResources(client, apiToken, template, "after"), policy);
    try {
      await verifyGroups(client, apiToken, groups, template.analytics2.Workspaces, pending);
      if (pending) record(pending.fd, "analytics-ready");
    } catch (error) {
      if (error instanceof FatalError) throw error;
      throw new FatalError(
        pending ? analyticsRecovery : `Cannot confirm Analytics workspaces. ${recovery}`,
      );
    }
    return { devices, uploaded, groupsReady: groups.size };
  }
  const receipt = Bun.file(`${home}/detroit-template-v1`);
  const digest = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([project, masked]))
    .digest("hex");
  if (await receipt.exists()) {
    const saved = await receipt.text();
    const [key, phase, ...steps] = saved.split("\n");
    if (key !== digest || steps.pop() !== "" || phase !== "acknowledged")
      throw new FatalError(`Interrupted import or changed Detroit identity/template. ${recovery}`);
    const ready = steps.at(-1) === "analytics-ready";
    if (ready) steps.pop();
    if (steps.some((step) => !/^checkout:[0-5]$/.test(step)))
      throw new FatalError(analyticsRecovery);
    log("template", "Upload already confirmed; verifying active Edge resources without replay");
    if (ready) return verify(false);
    const attempted = new Set(steps.map((step) => Number(step.slice(9))));
    const fd = openSync(`${home}/detroit-template-v1`, "a");
    try {
      return await verify(false, { fd, attempted });
    } finally {
      closeSync(fd);
    }
  }
  if (await Bun.file(`${home}/.env`).exists())
    throw new FatalError(`Missing import receipt for initialized project. ${recovery}`);
  await retry(() => ownedResources(client, apiToken, template, "before"), policy);
  let fd: number;
  try {
    fd = openSync(`${home}/detroit-template-v1`, "wx", 0o600);
  } catch {
    throw new FatalError(
      `Cannot reserve import. Check for another setup and a writable bootstrap volume. ${recovery}`,
    );
  }
  try {
    record(fd, digest);
    const directory = openSync(home, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(template));
      await upload(client, basicAuth(apiToken), bytes);
      record(fd, "acknowledged");
    } catch (error) {
      if (error instanceof FatalError) throw error;
      throw new FatalError(`Import outcome uncertain. ${recovery}`);
    }
    return await verify(true, { fd, attempted: new Set() });
  } finally {
    closeSync(fd);
  }
}
