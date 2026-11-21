/**
 * Litmus Edge DeviceHub GraphQL operations.
 */

import type { LEClient, LERequestOptions } from "./le-client.ts";

/** InputItem for GraphQL mutations (Key/Value). */
export interface LEItem {
  readonly Key: string;
  readonly Value: string;
}

/** Item returned from GraphQL queries (Name/Value). */
export interface LEItemOutput {
  readonly Name: string;
  readonly Value: string;
}

interface LEDriver {
  readonly ID: string;
  readonly Name: string;
}

interface LEDriverGroup {
  readonly ID: string;
  readonly Name: string;
  readonly Drivers: readonly LEDriver[] | null;
}

export interface LEDevice {
  readonly ID: string;
  readonly Name: string;
  readonly DriverID: string;
  readonly Properties: readonly LEItemOutput[];
  readonly MetaData: readonly LEItemOutput[];
  readonly Description: string;
}

export interface LERegister {
  readonly ID: string;
  readonly DeviceID: string;
  readonly Name: string;
  readonly TagName: string;
  readonly ValueType: string;
  readonly Properties: readonly LEItemOutput[];
  readonly MetaData: readonly LEItemOutput[];
  readonly Description: string;
}

const LIST_DRIVER_GROUPS = `query {
  ListDriverGroups(input: {}) {
    ID Name
    Drivers { ID Name }
  }
}`;

const LIST_DRIVER_PROPERTIES = `query {
  ListDriverGroups(input: {}) {
    Drivers { Name DeviceProperties { Name } }
  }
}`;

const LIST_DEVICES = `query {
  ListDevices { ID Name DriverID Properties { Name Value } MetaData { Name Value } Description }
}`;

const LIST_REGISTERS = `query ListRegisters($deviceId: UUID!) {
  ListRegisters(input: { DeviceID: $deviceId, Limit: 1000 }) {
    Registers { ID DeviceID Name TagName ValueType Properties { Name Value } MetaData { Name Value } Description }
  }
}`;

const CREATE_DEVICE = `mutation CreateDevice($input: CreateDeviceRequest!) {
  CreateDevice(input: $input) { ID Name DriverID Properties { Name Value } MetaData { Name Value } Description }
}`;

const UPDATE_DEVICE = `mutation UpdateDevice($input: UpdateDeviceRequest!) {
  UpdateDevice(input: $input) { ID Name DriverID Properties { Name Value } MetaData { Name Value } Description }
}`;

const DELETE_DEVICES = `mutation DeleteDevices($ids: [UUID!]!) {
  DeleteDevices(input: { IDs: $ids })
}`;

const CREATE_REGISTERS = `mutation CreateRegisters($input: CreateRegistersRequest!) {
  CreateRegisters(input: $input) { ID DeviceID Name TagName ValueType Properties { Name Value } MetaData { Name Value } Description }
}`;

const START_DEVICES = `mutation StartDevices($ids: [UUID!]!) {
  StartDevices(input: { IDs: $ids })
}`;

const STOP_DEVICES = `mutation StopDevices($ids: [UUID!]!) {
  StopDevices(input: { IDs: $ids })
}`;

const DOWNLOAD_DEVICE_LOG = `query DownloadDeviceLog($deviceId: UUID!) {
  DownloadDeviceLog(input: { DevID: $deviceId, ShowColorFormatting: false })
}`;

const DELETE_REGISTERS = `mutation DeleteRegisters($ids: [UUID!]!) {
  DeleteRegisters(input: { IDs: $ids })
}`;

const DELETE_DEVICE_REGISTERS = `mutation DeleteDeviceRegisters($deviceId: UUID!) {
  DeleteDeviceRegisters(input: { DevID: $deviceId })
}`;

/** Every GraphQL document sent to DeviceHub, for the schema contract test. */
export const DH_OPERATIONS: readonly string[] = [
  LIST_DRIVER_GROUPS,
  LIST_DRIVER_PROPERTIES,
  LIST_DEVICES,
  LIST_REGISTERS,
  CREATE_DEVICE,
  UPDATE_DEVICE,
  DELETE_DEVICES,
  CREATE_REGISTERS,
  START_DEVICES,
  STOP_DEVICES,
  DOWNLOAD_DEVICE_LOG,
  DELETE_REGISTERS,
  DELETE_DEVICE_REGISTERS,
];

// --- API ---

export class LEDeviceHub {
  constructor(private readonly client: LEClient) {}

  async listDriverGroups(options: LERequestOptions = {}): Promise<readonly LEDriverGroup[]> {
    const data = await this.client.gql<{ ListDriverGroups: LEDriverGroup[] }>(
      "/devicehub/v2",
      LIST_DRIVER_GROUPS,
      undefined,
      options,
    );
    return data.ListDriverGroups;
  }

  /** Device setting names each driver declares, keyed by driver name. */
  async listDriverPropertyNames(
    options: LERequestOptions = {},
  ): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const data = await this.client.gql<{
      ListDriverGroups: {
        Drivers: { Name: string; DeviceProperties: { Name: string }[] | null }[] | null;
      }[];
    }>("/devicehub/v2", LIST_DRIVER_PROPERTIES, undefined, options);
    const names = new Map<string, ReadonlySet<string>>();
    for (const group of data.ListDriverGroups)
      for (const driver of group.Drivers ?? [])
        names.set(driver.Name, new Set((driver.DeviceProperties ?? []).map((p) => p.Name)));
    return names;
  }

  async resolveDriverByName(name: string, options: LERequestOptions = {}): Promise<LEDriver> {
    const groups = await this.listDriverGroups(options);
    for (const group of groups) {
      if (!group.Drivers) continue;
      for (const driver of group.Drivers) {
        if (driver.Name === name) return driver;
      }
    }
    throw new Error(
      `LE driver "${name}" not found. Available drivers: ${groups.flatMap((g) => g.Drivers?.map((d) => d.Name) ?? []).join(", ")}`,
    );
  }

  async listDevices(options: LERequestOptions = {}): Promise<readonly LEDevice[]> {
    const data = await this.client.gql<{ ListDevices: LEDevice[] | null }>(
      "/devicehub/v2",
      LIST_DEVICES,
      undefined,
      options,
    );
    return data.ListDevices ?? [];
  }

  async listRegisters(
    deviceId: string,
    options: LERequestOptions = {},
  ): Promise<readonly LERegister[]> {
    const data = await this.client.gql<{
      ListRegisters: { Registers: LERegister[] } | null;
    }>("/devicehub/v2", LIST_REGISTERS, { deviceId }, options);
    return data.ListRegisters?.Registers ?? [];
  }

  async createDevice(
    input: {
      DriverID: string;
      Name: string;
      Properties: readonly LEItem[];
      MetaData?: readonly LEItem[];
      Description?: string;
    },
    options: LERequestOptions = {},
  ): Promise<LEDevice> {
    const data = await this.client.gql<{ CreateDevice: LEDevice }>(
      "/devicehub/v2",
      CREATE_DEVICE,
      {
        input: {
          ...input,
          Description: input.Description ?? "",
          AliasTopics: true,
        },
      },
      options,
    );
    return data.CreateDevice;
  }

  async updateDevice(
    input: {
      ID: string;
      Name: string;
      Properties: readonly LEItem[];
      MetaData?: readonly LEItem[];
      Description?: string;
    },
    options: LERequestOptions = {},
  ): Promise<LEDevice> {
    const data = await this.client.gql<{ UpdateDevice: LEDevice }>(
      "/devicehub/v2",
      UPDATE_DEVICE,
      {
        input: {
          ...input,
          Description: input.Description ?? "",
          AliasTopics: true,
        },
      },
      options,
    );
    return data.UpdateDevice;
  }

  async deleteDevices(ids: readonly string[], options: LERequestOptions = {}): Promise<void> {
    if (ids.length === 0) return;
    await this.client.gql("/devicehub/v2", DELETE_DEVICES, { ids }, options);
  }

  async createRegisters(
    registers: readonly {
      DeviceID: string;
      Name: string;
      TagName: string;
      ValueType: string;
      Properties: readonly LEItem[];
      MetaData?: readonly LEItem[];
      Description?: string;
    }[],
    options: LERequestOptions = {},
  ): Promise<readonly LERegister[]> {
    if (registers.length === 0) return [];
    const data = await this.client.gql<{ CreateRegisters: LERegister[] }>(
      "/devicehub/v2",
      CREATE_REGISTERS,
      {
        input: {
          Registers: registers.map((r) => ({
            ...r,
            Description: r.Description ?? "",
            PublishCoV: false,
          })),
        },
      },
      options,
    );
    return data.CreateRegisters;
  }

  async startDevices(ids: readonly string[], options: LERequestOptions = {}): Promise<void> {
    if (ids.length === 0) return;
    await this.client.gql("/devicehub/v2", START_DEVICES, { ids }, options);
  }

  async stopDevices(ids: readonly string[], options: LERequestOptions = {}): Promise<void> {
    if (ids.length === 0) return;
    await this.client.gql("/devicehub/v2", STOP_DEVICES, { ids }, options);
  }

  async downloadDeviceLog(
    deviceId: string,
    options: LERequestOptions = {},
  ): Promise<string | null> {
    const data = await this.client.gql<{ DownloadDeviceLog: string | null }>(
      "/devicehub/v2",
      DOWNLOAD_DEVICE_LOG,
      { deviceId },
      options,
    );
    return data.DownloadDeviceLog;
  }

  async deleteRegisters(ids: readonly string[], options: LERequestOptions = {}): Promise<void> {
    if (ids.length === 0) return;
    await this.client.gql("/devicehub/v2", DELETE_REGISTERS, { ids }, options);
  }

  async deleteDeviceRegisters(deviceId: string, options: LERequestOptions = {}): Promise<void> {
    await this.client.gql("/devicehub/v2", DELETE_DEVICE_REGISTERS, { deviceId }, options);
  }
}
