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

export function subscriptionInventory(t: typeof source) {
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

export function workspaceInventory(t: typeof source) {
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
