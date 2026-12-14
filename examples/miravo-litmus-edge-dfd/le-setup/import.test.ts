import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDevicesRunning } from "./device-activation.js";
import {
  connectorInventory,
  DeviceHub,
  inventory,
  subscriptionInventory,
  workspaceInventory,
} from "./devicehub.fixture.js";
import {
  bindDetroitIdentity,
  bundledTarget,
  bundledToken,
  loadPlantIdentity,
  withSetupLock,
} from "./identity.js";
import { importTemplate } from "./le-template.js";
import source from "./le-template.json";

const plant = "46f8edf8-48a1-4722-81d9-3f430be40c37";
const template = bindDetroitIdentity(source, plant);
const token = "offline-token";
const password = "offline-password";
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

class Edge extends DeviceHub {
  workspaces: ReturnType<typeof workspaceInventory> = new Map();
  connectors: ReturnType<typeof connectorInventory> = [];
  subscriptions: ReturnType<typeof subscriptionInventory> = new Map();
  omitSubscription = false;
  imported = false;
  checkouts = 0;
  checkoutInterrupted = false;
  lockOwner = "guest";
  keepLock = false;
  unlocked = new Set<string>();
  omitWriter = false;
  missing?: ReturnType<typeof connectorInventory>[number];
  rejectInventory = false;
  outage = "";
  sessions = 0;
  outcome: "ok" | "lost" | "failed" | "missing" = "ok";
  groups: string[] = [];
  override async delete(): Promise<never> {
    throw new Error("Unexpected global session delete");
  }
  override async post<T>() {
    this.sessions++;
    return { status: 200, data: { id: "upload-1" } as T };
  }
  override async uploadMultipart(_path: string, bytes: Uint8Array) {
    const uploaded = JSON.parse(new TextDecoder().decode(bytes)) as typeof template;
    this.devices = inventory(uploaded);
    this.imported = true;
    this.subscriptions = subscriptionInventory(uploaded);
    if (this.omitSubscription) this.subscriptions.delete(uploaded.cc.instances[1].id);
    this.workspaces = workspaceInventory(uploaded);
    this.groups = uploaded.analytics2.Workspaces.map((w) => w.Name);
    this.connectors.push(
      ...connectorInventory(uploaded).filter((c) => JSON.parse(c.Config).password === password),
    );
    if (this.omitWriter) this.missing = this.connectors.pop();
    if (this.outcome === "lost") throw new Error(`response lost: ${password}`);
    const cc =
      this.outcome === "failed"
        ? { name: "cc", status: "failed", error: `already exists ${password}` }
        : { name: "Cloud Connectors", status: "completed" };
    const components = ["Device Hub", "Analytics", "Stats", "Digital Twins"].map((name) => ({
      name,
      status: "completed",
    }));
    if (this.outcome !== "missing") components.push(cc);
    return { status: 200, data: { status: { components } } };
  }
  override async gql<T>(path: string, query: string, vars?: Record<string, unknown>) {
    const twins = [...template.dtwin.instances, ...template.dtwin.models];
    if (path === "/devicehub/v2") return super.gql<T>(path, query, vars);
    let data: unknown;
    if (
      this.imported &&
      (path === "/cc/v2" || path === "/analytics/v3") &&
      this.outage &&
      query.includes(this.outage)
    ) {
      this.outage = "";
      return { status: 503, data: null as T };
    }
    if (path === "/cc/v2" && query.includes("ListInstances")) {
      if (this.rejectInventory)
        return { status: 200, data: null as T, errors: [{ message: "denied" }] };
      data = { ListInstances: this.connectors };
    } else if (path === "/cc/v2" && query.includes("ListSubscriptionsWithPagingAndFilter")) {
      if (!vars?.input) throw new Error("Missing connector subscription input");
      const { InstanceID } = vars.input as { InstanceID: string };
      data = { ListSubscriptionsWithPagingAndFilter: this.subscriptions.get(InstanceID) };
    } else if (query.includes("ListModels"))
      data = {
        ListInstances: this.imported
          ? template.dtwin.instances.map((i) => ({
              ID: i.id,
              Name: i.name,
              ModelID: i.modelId,
              Topic: i.topic,
            }))
          : [],
        ListModels: this.imported
          ? template.dtwin.models.map((m) => ({ ID: m.id, Name: m.name }))
          : [],
      };
    else if (query.includes("GetWorkspaceProcessors"))
      data = this.workspaces.get(String(vars?.workspaceID));
    else if (query.includes("GetGroups")) data = { GetGroups: this.groups };
    else if (query.includes("GetGroupLockStatus")) {
      const group = String(vars?.input);
      if (!this.groups.includes(group)) throw new Error("Unknown workspace");
      data = {
        GetGroupLockStatus: this.unlocked.has(group)
          ? null
          : { GroupName: group, LockedBy: this.lockOwner },
      };
    } else if (query.includes("SetGroupLockStatus")) {
      this.checkouts++;
      if (this.checkoutInterrupted) throw new Error("response lost");
      if (!vars?.i) throw new Error("Missing lock input");
      const { GroupName, Mode } = vars.i as { GroupName: string; Mode: string };
      if (!this.keepLock && Mode === "CHECKOUT") this.unlocked.add(GroupName);
      data = { SetGroupLockStatus: null };
    } else if (query.includes("ListStaticAttributes"))
      data = {
        ListStaticAttributes: twins
          .find((t) => t.id === vars?.id)
          ?.staticAttributes.map((a) => ({ Key: a.key, Value: a.value })),
      };
    else throw new Error("Unexpected request");
    return { status: 200, data: data as T };
  }
}

function project() {
  const home = mkdtempSync(join(tmpdir(), "detroit-import-"));
  homes.push(home);
  const edge = new Edge();
  const run = (content = template, name = "detroit", owner = plant) =>
    importTemplate(edge, token, content, owner, password, name, home);
  return { edge, run, home };
}

test("bundled bootstrap needs the local Edge and matching owner before any auth changes", async () => {
  expect(() => bundledTarget("external", "443")).toThrow("LE_HOST");
  expect(() => bundledTarget("litmus-edge", "8443")).toThrow("LE_PORT");
  const { home } = project();
  const edge = project().home;
  let mutations = 0;
  const bootstrap = async () => {
    mutations++;
    return token;
  };
  const run = () => bundledToken("detroit", plant, bootstrap, home, edge);
  const marker = join(edge, ".detroit-owner");
  await expect(run()).rejects.toThrow("ownership mismatch");
  await Bun.write(marker, `other:bundled:${plant}`);
  await expect(run()).rejects.toThrow("ownership mismatch");
  expect(mutations).toBe(0);
  await Bun.write(marker, `detroit:bundled:${plant}`);
  expect(await run()).toBe(token);
  await Bun.write(join(home, "detroit-template-v1"), "pending");
  expect(await run()).toBe(token);
  await Bun.write(join(home, ".env"), "EDGE_API_TOKEN=published");
  expect(await run()).toBe("published");
  await Bun.write(marker, `other:bundled:${plant}`);
  await expect(run()).rejects.toThrow("ownership mismatch");
  expect(mutations).toBe(1);
});

test("setup excludes another process until the last phase exits, including on failure", async () => {
  const { home } = project();
  const run = () => withSetupLock(async () => 1, home);
  await expect(
    withSetupLock(async () => {
      await expect(run()).rejects.toThrow("already running");
      throw new Error("history unavailable");
    }, home),
  ).rejects.toThrow("history unavailable");
  expect(await run()).toBe(1);
});

test("an orphaned receipt prevents a new bootstrap claim", async () => {
  const { home } = project();
  const bootstrap = project().home;
  await Bun.write(join(home, "miravo-id"), plant);
  await Bun.write(join(home, "detroit-owner"), `detroit:bundled:${plant}`);
  await Bun.write(join(bootstrap, "detroit-template-v1"), "interrupted");
  await expect(loadPlantIdentity("detroit", home, bootstrap)).rejects.toThrow("ownership");
  expect(readdirSync(bootstrap)).toEqual(["detroit-template-v1"]);
});

test("an unrecorded partial import cannot be adopted even with a matching device marker", async () => {
  const { edge, run } = project();
  edge.devices = inventory(template).slice(0, 1);
  await expect(run()).rejects.toThrow("fresh bundled project");
  expect(edge.sessions).toBe(0);
});

test("duplicate workspaces block upload but repeated positions share one checkout per group", async () => {
  const { edge, run } = project();
  const changed = structuredClone(template);
  const { Workspaces } = changed.analytics2;
  Workspaces.push({ ...Workspaces[0] });
  await expect(run(changed)).rejects.toThrow("analytics workspaces");
  expect(edge.sessions).toBe(0);
  const { groupsReady } = await run();
  expect(groupsReady).toBe(6);
  expect(edge.checkouts).toBe(6);
});

test("a pre-existing workspace name cannot authorize an upload or forced checkout", async () => {
  const { edge, run } = project();
  edge.groups = ["energy"];
  await expect(run()).rejects.toThrow("unrecorded analytics groups");
  expect(edge.sessions).toBe(0);
});

test("both enabled connector routes must be present before a session is created", async () => {
  const { edge, run } = project();
  const changed = structuredClone(template);
  changed.cc.instances[0].topics[0].enabled = false;
  await expect(run(changed)).rejects.toThrow("two enabled Detroit PostgreSQL routes");
  expect(edge.sessions).toBe(0);
  await run();
  expect(edge.connectors).toHaveLength(16);
});

test("rerun verifies only the eleven owned devices without duplicating connectors or bouncing drivers", async () => {
  const { edge, run, home } = project();
  const first = await run();
  expect(first.uploaded).toBe(true);
  edge.devices.push({ ...edge.devices[0], ID: "extra", Name: "unrelated" });
  const second = await run();
  expect(second.uploaded).toBe(false);
  expect(edge.sessions).toBe(1);
  expect(edge.connectors).toHaveLength(16);
  expect(edge.checkouts).toBe(6);
  for (const result of [first, second])
    expect(await ensureDevicesRunning(edge, token, result.devices)).toBe(11);
  expect(edge.starts.sort()).toEqual(template.devicehub.Devs.map((d) => d.Dev.id).sort());
  for (const path of readdirSync(home)) {
    const text = readFileSync(join(home, path), "utf8");
    expect(text).not.toContain(password);
    expect(text).not.toContain(token);
  }
});

for (const outcome of ["lost", "failed", "missing"] as const) {
  test(`no replay after ${outcome} Integration result`, async () => {
    const { edge, run } = project();
    edge.outcome = outcome;
    await expect(run()).rejects.toThrow("Do not delete the receipt");
    edge.outcome = "ok";
    await expect(run()).rejects.toThrow("Interrupted import");
    expect(edge.sessions).toBe(1);
    expect(edge.connectors).toHaveLength(16);
  });
}

test("concurrent setup cannot submit two sessions", async () => {
  const { edge, run } = project();
  const outcomes = await Promise.allSettled([run(), run()]);
  expect(outcomes.some((r) => r.status === "fulfilled")).toBe(true);
  expect(edge.sessions).toBe(1);
  expect(edge.connectors).toHaveLength(16);
});

test("a receipt never authorizes another project, plant, export or changed live inventory", async () => {
  const { edge, run } = project();
  await run();
  await expect(run(template, "other")).rejects.toThrow("identity/template");
  const other = crypto.randomUUID();
  await expect(run(template, "detroit", other)).rejects.toThrow("ownership mismatch");
  await expect(run(bindDetroitIdentity(source, other), "detroit", other)).rejects.toThrow(
    "identity/template",
  );
  const changed = structuredClone(template);
  changed.cc.instances[0].id = crypto.randomUUID();
  await expect(run(changed)).rejects.toThrow("identity/template");
  const device = edge.devices[0];
  device.MetaData[0].Value = "foreign";
  await expect(run()).rejects.toThrow("ownership mismatch");
  edge.devices = inventory(template);
  edge.devices[0].Properties = [];
  await expect(run()).rejects.toThrow("ownership mismatch");
  edge.devices = inventory(template);
  edge.devices[0].ID = crypto.randomUUID();
  await expect(run()).rejects.toThrow("ownership mismatch");
  expect(edge.sessions).toBe(1);
});

test("a two-writer receipt cannot authorize a history upgrade or another upload", async () => {
  const { edge, run, home } = project();
  const key = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(["detroit", template]))
    .digest("hex");
  await Bun.write(join(home, "detroit-template-v1"), `${key}\nacknowledged\nanalytics-ready\n`);
  await expect(run()).rejects.toThrow("identity/template");
  expect(edge.sessions).toBe(0);
});

test("a connector alone blocks the first import before session creation", async () => {
  const { edge, run } = project();
  edge.connectors = connectorInventory(template).slice(0, 1);
  await expect(run()).rejects.toThrow("connector");
  expect(edge.sessions).toBe(0);
});

test("a denied connector read blocks import and a missing writer after upload blocks checkout", async () => {
  const { edge, run } = project();
  edge.rejectInventory = true;
  await expect(run()).rejects.toThrow("cc:View");
  expect(edge.sessions).toBe(0);
  edge.rejectInventory = false;
  edge.omitWriter = true;
  await expect(run()).rejects.toThrow("connector count");
  expect(edge.checkouts).toBe(0);
  await expect(run()).rejects.toThrow("connector count");
  if (!edge.missing) throw new Error("Expected missing history writer");
  edge.connectors.push(edge.missing);
  expect((await run()).groupsReady).toBe(6);
  expect(edge.sessions).toBe(1);
});

test("connector drift cannot hide behind owned twins or trigger another upload", async () => {
  const { edge, run } = project();
  await run();
  const [first, second, ...rest] = edge.connectors.toReversed();
  for (const changed of [
    [],
    [{ ...first, Enabled: false }],
    [{ ...first, InstanceID: "other" }],
    [{ ...first, Config: second.Config }],
    [{ ...first, Config: "invalid" }],
    [{ ...first, Config: JSON.stringify({ ...JSON.parse(first.Config), password: "foreign" }) }],
    [{ ...first, Config: JSON.stringify({ ...JSON.parse(first.Config), unexpected: true }) }],
    [first, first],
  ]) {
    edge.connectors = [second, ...rest, ...changed];
    await expect(run()).rejects.toThrow("connector");
  }
  expect(edge.sessions).toBe(1);
});

test("missing subscription after upload blocks checkout without replay", async () => {
  const { edge, run } = project();
  edge.omitSubscription = true;
  await expect(run()).rejects.toThrow("subscription");
  expect(edge.checkouts).toBe(0);
  expect(edge.sessions).toBe(1);
});

test("reruns reject changed or incomplete subscriptions even with all writers online", async () => {
  const { edge, run } = project();
  await run();
  for (const [id, page] of edge.subscriptions) {
    const [topic] = page.Subscriptions;
    for (const update of [
      { Enabled: false },
      { IsLocalToRemote: false },
      { LocalName: "other" },
      { RemoteName: "other" },
      { TopicID: "other" },
    ]) {
      edge.subscriptions.set(id, { ...page, Subscriptions: [{ ...topic, ...update }] });
      await expect(run()).rejects.toThrow("subscription");
    }
    for (const update of [
      { TotalCount: 2 },
      { Last: false },
      { Subscriptions: [] },
      { Subscriptions: [topic, topic] },
    ]) {
      edge.subscriptions.set(id, { ...page, ...update });
      await expect(run()).rejects.toThrow("subscription");
    }
    edge.subscriptions.set(id, page);
  }
  expect(edge.sessions).toBe(1);
  expect(edge.checkouts).toBe(6);
});

for (const operation of [
  "ListInstances",
  "ListSubscriptionsWithPagingAndFilter",
  "GetWorkspaceProcessors",
]) {
  test(`transient ${operation} outage after upload retries without replay`, async () => {
    const { edge, run } = project();
    edge.outage = operation;
    expect((await run()).groupsReady).toBe(6);
    expect(edge.sessions).toBe(1);
    expect(edge.checkouts).toBe(6);
  });
}

test("offline writers cannot pass rerun verification", async () => {
  const { edge, run } = project();
  await run();
  edge.connectors[0].Online = false;
  await expect(run()).rejects.toThrow("connector not online");
  expect(edge.sessions).toBe(1);
  expect(edge.checkouts).toBe(6);
}, 20000);

test("a completed receipt cannot hide live publisher drift or authorize replay", async () => {
  const { edge, run } = project();
  await run();
  const workspace = [...edge.workspaces.values()].find((w) => w.GetWorkspace.Name === "energy");
  const writer = workspace?.GetWorkspaceProcessors.find((p) => p.Function === "DataHub Publish");
  if (!workspace || !writer) throw new Error("Missing energy publisher");
  const original = { ...writer };
  const Parameters = writer.Parameters.map((p) =>
    p.Key === "topic" ? { ...p, Value: "other" } : p,
  );
  for (const change of [{ Active: false }, { ID: "other" }, { EventInputs: [] }, { Parameters }]) {
    Object.assign(writer, original, change);
    await expect(run()).rejects.toThrow("publisher");
  }
  Object.assign(writer, original);
  const gate = workspace.GetWorkspaceProcessors.find((p) => p.ID === writer.EventInputs[0]);
  if (!gate) throw new Error("Missing energy gate");
  const saved = { ...gate };
  gate.EventInputs = [];
  await expect(run()).rejects.toThrow("publisher");
  Object.assign(gate, saved);
  gate.Parameters = gate.Parameters.map((p) =>
    p.Key === "field_name" ? { ...p, Value: "source" } : p,
  );
  await expect(run()).rejects.toThrow("publisher");
  Object.assign(gate, saved);
  workspace.GetWorkspace.ID = crypto.randomUUID();
  await expect(run()).rejects.toThrow("publisher");
  expect(edge.sessions).toBe(1);
  expect(edge.checkouts).toBe(6);
});

test("checkout requires a guest import lock and confirmed release", async () => {
  const { edge, run } = project();
  edge.lockOwner = "operator";
  await expect(run()).rejects.toThrow("Analytics");
  expect(edge.checkouts).toBe(0);
  edge.lockOwner = "guest";
  edge.keepLock = true;
  await expect(run()).rejects.toThrow("Analytics");
  expect(edge.checkouts).toBe(1);
  edge.keepLock = false;
  edge.unlocked.add(template.analytics2.Positions[0].GroupName);
  expect((await run()).groupsReady).toBe(6);
  expect(edge.checkouts).toBe(6);
  expect(edge.sessions).toBe(1);
});

test("interrupted checkout blocks success and never forces another checkout", async () => {
  const { edge, run } = project();
  edge.checkoutInterrupted = true;
  await expect(run()).rejects.toThrow("Analytics");
  const attempted = edge.checkouts;
  expect(attempted).toBeGreaterThan(0);
  edge.checkoutInterrupted = false;
  await expect(run()).rejects.toThrow("Analytics");
  expect(edge.checkouts).toBe(attempted);
  expect(edge.sessions).toBe(1);
});

for (const [suffix, key] of [
  ["conveyor_inspect", "EnableTLS"],
  ["compressor_001", "Zero-Based Addressing"],
]) {
  test(`rerun refuses live ${key} drift`, async () => {
    const { edge, run } = project();
    await run();
    const device = edge.devices.find((d) => d.Name.endsWith(suffix));
    const setting = device?.Properties.find((p) => p.Name === key);
    if (!setting) throw new Error(`Missing ${suffix} ${key}`);
    setting.Value = "0";
    await expect(run()).rejects.toThrow("ownership mismatch");
    expect(edge.sessions).toBe(1);
  });
}

for (const [suffix, key] of [
  ["press_op40", "address"],
  ["compressor_001", "endianness"],
  ["pump_coolant", "Name"],
  ["cnc_op10", "Name"],
  ["genset_001", "ValueType"],
  ["vfd_001", "duplicate"],
  ["robot_pack", "missing"],
]) {
  test(`rerun refuses ${suffix} register drift: ${key}`, async () => {
    const { edge, run } = project();
    await run();
    const device = edge.devices.find((d) => d.Name.endsWith(suffix));
    const rows = edge.registers.filter((r) => r.DeviceID === device?.ID);
    const row = rows.at(-1);
    if (!row) throw new Error(`Missing ${suffix} registers`);
    if (key === "missing") edge.registers = edge.registers.filter((r) => r !== row);
    else if (key === "duplicate") Object.assign(row, rows[0]);
    else if (key === "Name" || key === "ValueType") row[key] = "other";
    else {
      const property = row.Properties.find((p) => p.Name === key);
      if (!property) throw new Error(`Missing ${suffix} ${key}`);
      property.Value = "999";
    }
    await expect(run()).rejects.toThrow("ownership mismatch");
    expect(edge.sessions).toBe(1);
  });
}
