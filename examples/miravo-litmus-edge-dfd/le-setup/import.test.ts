import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDevicesRunning } from "./device-activation.js";
import { LEClient } from "./http.js";
import { bindDetroitIdentity } from "./identity.js";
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

function inventory(t: typeof template) {
  return t.devicehub.Devs.map(({ Dev }) => ({
    ID: Dev.id,
    Name: Dev.name,
    DriverID: Dev.driverId,
    MetaData: [{ Name: "miravo", Value: Dev.meta_tags.miravo }],
    Properties: Object.entries(Dev.settings).map(([Name, Value]) => ({ Name, Value })),
  }));
}

class Edge extends LEClient {
  constructor() {
    super({ baseUrl: "https://unused.invalid" });
  }
  devices: ReturnType<typeof inventory> = [];
  connectors = 0;
  sessions = 0;
  starts: string[] = [];
  outcome: "ok" | "lost" | "failed" | "missing" = "ok";
  groups: string[] = [];
  invalidLog = false;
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
    this.connectors += uploaded.cc.instances.filter(
      (c) => JSON.parse(c.config).password === password,
    ).length;
    if (this.outcome === "lost") throw new Error(`response lost: ${password}`);
    const cc =
      this.outcome === "failed"
        ? { name: "cc", status: "failed", error: `already exists ${password}` }
        : { name: "cc", status: "completed" };
    const components = ["devicehub", "analytics2", "stats", "dtwin"].map((name) => ({
      name,
      status: "completed",
    }));
    if (this.outcome !== "missing") components.push(cc);
    return { status: 200, data: { status: { components } } };
  }
  override async gql<T>(_path: string, query: string, vars?: Record<string, unknown>) {
    const live = this.connectors > 0;
    const twins = [...template.dtwin.instances, ...template.dtwin.models];
    const input = vars?.i as { DevID: string; IDs: string[] };
    let data: unknown;
    if (query.includes("ListDevices")) data = { ListDevices: this.devices };
    else if (query.includes("ListModels"))
      data = {
        ListInstances: live
          ? template.dtwin.instances.map((i) => ({
              ID: i.id,
              Name: i.name,
              ModelID: i.modelId,
              Topic: i.topic,
            }))
          : [],
        ListModels: live ? template.dtwin.models.map((m) => ({ ID: m.id, Name: m.name })) : [],
      };
    else if (query.includes("GetGroups")) data = { GetGroups: this.groups };
    else if (query.includes("ListStaticAttributes"))
      data = {
        ListStaticAttributes: twins
          .find((t) => t.id === vars?.id)
          ?.staticAttributes.map((a) => ({ Key: a.key, Value: a.value })),
      };
    else if (query.includes("ListDriverGroups"))
      data = {
        ListDriverGroups: [
          {
            Drivers: [
              {
                Name: "OPC UA Client Advanced",
                ID: template.devicehub.Devs.find((d) => d.Dev.settings.ServerURL)?.Dev.driverId,
              },
            ],
          },
        ],
      };
    else if (query.includes("DownloadDeviceLog")) {
      if (this.invalidLog) return { status: 503, data: null as T };
      if (!this.starts.includes(input.DevID))
        return { status: 200, data: null as T, errors: [{ message: "not found" }] };
      data = { DownloadDeviceLog: "" };
    } else if (query.includes("StartDevices")) {
      this.starts.push(...input.IDs);
      data = { StartDevices: true };
    } else if (query.includes("ListRegisters"))
      data = { ListRegisters: { Registers: [{ ID: "probe" }] } };
    else if (query.includes("RegistersStates"))
      data = { RegistersStates: [{ ID: "probe", State: "OK" }] };
    else throw new Error("Unexpected request");
    return { status: 200, data: data as T };
  }
}

function project() {
  const home = mkdtempSync(join(tmpdir(), "detroit-import-"));
  homes.push(home);
  const edge = new Edge();
  const run = (content = template, name = "detroit") =>
    importTemplate(edge, token, content, password, name, home);
  return { edge, run, home };
}

test("an unrecorded partial import cannot be adopted even with a matching device marker", async () => {
  const { edge, run } = project();
  edge.devices = inventory(template).slice(0, 1);
  await expect(run()).rejects.toThrow("fresh bundled project");
  expect(edge.sessions).toBe(0);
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
  expect(edge.connectors).toBe(2);
});

test("rerun verifies only the eleven owned devices without duplicating connectors or bouncing drivers", async () => {
  const { edge, run, home } = project();
  const first = await run();
  expect(first.uploaded).toBe(true);
  edge.devices.push({ ...edge.devices[0], ID: "extra", Name: "unrelated" });
  const second = await run();
  expect(second.uploaded).toBe(false);
  expect(edge.sessions).toBe(1);
  expect(edge.connectors).toBe(2);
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
    expect(edge.connectors).toBe(2);
  });
}

test("concurrent setup cannot submit two sessions", async () => {
  const { edge, run } = project();
  const outcomes = await Promise.allSettled([run(), run()]);
  expect(outcomes.some((r) => r.status === "fulfilled")).toBe(true);
  expect(edge.sessions).toBe(1);
  expect(edge.connectors).toBe(2);
});

test("a receipt never authorizes another project, plant, export or changed live inventory", async () => {
  const { edge, run } = project();
  await run();
  await expect(run(template, "other")).rejects.toThrow("identity/template");
  await expect(run(bindDetroitIdentity(source, crypto.randomUUID()))).rejects.toThrow(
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

test("unknown device health is neither a successful start nor permission to restart", async () => {
  const { edge, run } = project();
  const { devices } = await run();
  edge.invalidLog = true;
  await expect(ensureDevicesRunning(edge, token, devices)).rejects.toThrow("Cannot verify");
  expect(edge.starts).toHaveLength(0);
});
