import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderApplianceTemplate } from "../scripts/appliance-template.ts";
import { ensureDevicesRunning } from "./device-activation.js";
import { connectorInventory, Edge, inventory } from "./devicehub.fixture.js";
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

function project() {
  const home = mkdtempSync(join(tmpdir(), "detroit-import-"));
  homes.push(home);
  const edge = new Edge(template, password);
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

test("Edge 4.4.2 service names confirm one import across restarts", async () => {
  const { edge, run } = project();
  edge.outcome = "442";
  edge.lockOwner = "";
  const first = await run();
  expect(first.uploaded).toBe(true);
  expect(await ensureDevicesRunning(edge, token, first.devices)).toBe(11);
  const resumed = await run();
  expect(resumed.uploaded).toBe(false);
  expect(await ensureDevicesRunning(edge, token, resumed.devices)).toBe(11);
  expect(edge.starts).toHaveLength(11);
  expect(edge.sessions).toBe(1);
  expect(edge.checkouts).toBe(0);
});

for (const outcome of ["lost", "failed", "missing", "duplicate"] as const) {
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
    [{ ...first, ProviderID: "other" }],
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

test("Detroit equipment has the same unique serials in bundled and appliance imports", async () => {
  const { edge, run } = project();
  await run();
  const preview = JSON.parse(
    renderApplianceTemplate(JSON.stringify(source), {
      DETROIT_HOST: "192.0.2.10",
    }),
  ) as typeof source;
  const plates = (twins: typeof source.dtwin.instances) =>
    twins.map(({ name, staticAttributes }) => {
      const read = (key: string) => staticAttributes.find((a) => a.key === key)?.value;
      return { name, serial: read("serial_number"), manufacturer: read("manufacturer") };
    });
  const uploaded = plates(edge.uploadedTwins);
  expect(uploaded).toEqual(plates(preview.dtwin.instances));
  expect(new Set(uploaded.map((plate) => plate.serial)).size).toBe(11);
  for (const plate of uploaded) {
    expect(plate.serial).toBeTruthy();
    expect(plate.serial).not.toBe("SN-0000");
    expect(plate.manufacturer).toBeTruthy();
    expect(plate.manufacturer).not.toBe("Miravo Industrial");
  }
  expect(plates(template.dtwin.instances)).toEqual(plates(source.dtwin.instances));
});
