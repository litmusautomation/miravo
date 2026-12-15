import { LEClient } from "./http.js";
import source from "./le-template.json";

function properties(settings: Partial<Record<string, string>>) {
  return Object.entries(settings).map(([Name, Value]) => ({ Name, Value }));
}

export function inventory(t: typeof source) {
  return t.devicehub.Devs.map(({ Dev }) => ({
    ID: Dev.id,
    Name: Dev.name,
    DriverID: Dev.driverId,
    MetaData: [{ Name: "miravo", Value: Dev.meta_tags.miravo }],
    Properties: properties(Dev.settings),
  }));
}

export function connectorInventory(t: typeof source) {
  return t.cc.instances.map((c) => ({
    InstanceID: c.id,
    ProviderID: c.providerId,
    Enabled: c.enabled,
    Online: true,
    System: false,
    Config: c.config,
  }));
}

function subscriptionInventory(t: typeof source) {
  return new Map(
    t.cc.instances.map((c) => [
      c.id,
      {
        Subscriptions: c.topics.map((topic) => ({
          TopicID: topic.id,
          Enabled: topic.enabled,
          IsLocalToRemote: topic.isLocalToRemote,
          LocalName: topic.localName,
          RemoteName: topic.remoteName,
        })),
        TotalCount: c.topics.length,
        Last: true,
      },
    ]),
  );
}

function workspaceInventory(t: typeof source) {
  const { Workspaces, Positions, Processors } = t.analytics2;
  return new Map(
    Workspaces.map(({ ID, Name }) => {
      const ids = new Set(Positions.filter((p) => p.WorkspaceID === ID).map((p) => p.ID));
      return [
        ID,
        {
          GetWorkspace: { ID, Name },
          GetWorkspaceProcessors: Processors.filter((p) => ids.has(p.ID)).map((p) => ({
            ID: p.ID,
            Function: p.FunctionName,
            Active: p.IsActive,
            EventInputs: p.InputEvents,
            Parameters: Object.entries(p.Config.settings).map(([Key, v]) => ({
              Key,
              Value: String(v),
            })),
          })),
        },
      ];
    }),
  );
}

export class DeviceHub extends LEClient {
  constructor() {
    super({ baseUrl: "https://unused.invalid" });
  }
  devices: ReturnType<typeof inventory> = [];
  registers = source.devicehub.Devs.flatMap(({ Registers }) =>
    Registers.map((r) => ({
      ID: r.id,
      DeviceID: r.deviceId,
      Name: r.name,
      TagName: r.tag_name,
      ValueType: r.value_type,
      Properties: properties("settings" in r ? r.settings : {}),
    })),
  );
  starts: string[] = [];
  stops: string[] = [];
  invalidLog = false;
  samples: { ID: string; State: string }[][] = [];

  override async gql<T>(path: string, query: string, vars?: Record<string, unknown>) {
    if (path !== "/devicehub/v2") throw new Error("Unexpected request");
    const input = vars?.i as { DevID: string; DeviceID: string; IDs: string[]; Limit: number };
    let data: unknown;
    if (query.includes("ListDevices")) data = { ListDevices: this.devices };
    else if (query.includes("ListDriverGroups")) {
      const opc = source.devicehub.Devs.find((d) => d.Dev.settings.ServerURL);
      data = {
        ListDriverGroups: [
          { Drivers: [{ Name: "OPC UA Client Advanced", ID: opc?.Dev.driverId }] },
        ],
      };
    } else if (query.includes("DownloadDeviceLog")) {
      if (this.invalidLog) return { status: 503, data: null as T };
      if (!this.starts.includes(input.DevID))
        return { status: 200, data: null as T, errors: [{ message: "not found" }] };
      data = { DownloadDeviceLog: "" };
    } else if (query.includes("StartDevices")) {
      this.starts.push(...input.IDs);
      data = { StartDevices: true };
    } else if (query.includes("StopDevices")) {
      this.stops.push(...input.IDs);
      data = { StopDevices: true };
    } else if (query.includes("ListRegisters")) {
      const rows = this.registers.filter((r) => r.DeviceID === input.DeviceID);
      data = {
        ListRegisters: {
          Registers: rows.slice(0, input.Limit),
          TotalCount: rows.length,
          Last: rows.length <= input.Limit,
        },
      };
    } else if (query.includes("RegistersStates")) {
      data = {
        RegistersStates: this.samples.shift() ?? input.IDs.map((ID) => ({ ID, State: "OK" })),
      };
    } else throw new Error("Unexpected request");
    return { status: 200, data: data as T };
  }
}

export class Edge extends DeviceHub {
  constructor(
    private readonly template: typeof source,
    private readonly password: string,
  ) {
    super();
  }
  workspaces: ReturnType<typeof workspaceInventory> = new Map();
  connectors: ReturnType<typeof connectorInventory> = [];
  subscriptions: ReturnType<typeof subscriptionInventory> = new Map();
  omitSubscription = false;
  imported = false;
  uploadedTwins: typeof source.dtwin.instances = [];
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
  outcome: "ok" | "lost" | "failed" | "missing" | "duplicate" | "442" = "ok";
  groups: string[] = [];
  override async delete(): Promise<never> {
    throw new Error("Unexpected global session delete");
  }
  override async post<T>() {
    this.sessions++;
    return { status: 200, data: { id: "upload-1" } as T };
  }
  override async uploadMultipart(_path: string, bytes: Uint8Array) {
    const { password } = this;
    const uploaded = JSON.parse(new TextDecoder().decode(bytes)) as typeof source;
    this.uploadedTwins = uploaded.dtwin.instances;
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
    if (this.outcome === "duplicate") components.push({ name: "loopedge-cc", status: "completed" });
    if (this.outcome === "442") {
      for (const writer of this.connectors) {
        writer.ProviderID = "13e1ec1f-4774-4515-8af9-26fccd4590a8";
        writer.Config = JSON.stringify({ ...JSON.parse(writer.Config), password: "<protected>" });
      }
      for (const d of this.devices) {
        d.ID = d.ID.toUpperCase();
        d.DriverID = d.DriverID.toUpperCase();
        if (d.Properties.some((p) => p.Name === "BrokerAddress"))
          d.Properties = d.Properties.filter(
            (p) => !["BrokerAddress", "SecurityMode"].includes(p.Name),
          );
      }
      for (const r of this.registers) {
        r.ID = r.ID.toUpperCase();
        r.DeviceID = r.DeviceID.toUpperCase();
      }
      const names = [
        "loopedge-devicehub",
        "loopedge-analytics2",
        "loopedge-stats",
        "loopedge-dt",
        "loopedge-cc",
      ];
      for (const [i, component] of components.entries()) component.name = names[i];
    }
    return { status: 200, data: { status: { components } } };
  }
  override async gql<T>(path: string, query: string, vars?: Record<string, unknown>) {
    const { template } = this;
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
              ModelID: this.outcome === "442" ? i.modelId.toUpperCase() : i.modelId,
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
