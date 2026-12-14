import { describe, expect, spyOn, test } from "bun:test";
import { MiravoError, type ProtocolName } from "@miravo/shared";
import {
  type ApplyDesiredState,
  type ApplyOptions,
  buildApplyPlan,
  type DesiredDevice,
  executePlan,
} from "./le-apply.ts";
import { LEClientError } from "./le-client.ts";
import type { LEDevice, LEDeviceHub } from "./le-devicehub.ts";
import type { LEDigitalTwins, LEInstance } from "./le-digital-twins.ts";
import { getDriverName } from "./le-drivers.ts";

interface TestStaticAttributeWrite {
  readonly ModelID?: string;
  readonly InstanceID?: string;
  readonly Key: string;
  readonly Value: string;
}

interface TestInstanceStaticAttributeUpdate {
  readonly ID: string;
  readonly ModelID?: string | null;
  readonly InstanceID?: string | null;
  readonly Key: string;
  readonly Value: string;
}

function createInstanceRuntimeMethods(): Pick<
  LEDigitalTwins,
  "createInstance" | "listParameters" | "setInstanceParameters" | "setInstanceState"
> {
  return {
    async createInstance(input: {
      ModelID: string;
      Name: string;
      Topic: string;
      Interval: number;
      FlatHierarchy?: boolean;
    }) {
      return {
        ID: "inst-created",
        ModelID: input.ModelID,
        Name: input.Name,
        Topic: input.Topic,
        Interval: input.Interval,
        FlatHierarchy: input.FlatHierarchy ?? null,
        Version: 1,
      };
    },
    async listParameters() {
      return [{ ID: "param-device", OwnerID: "inst-created", Name: "device", Value: "" }];
    },
    async setInstanceParameters() {},
    async setInstanceState() {},
  };
}

function createDesiredState(deviceName: string): ApplyDesiredState {
  const device: DesiredDevice = {
    assetId: "pump-001",
    modelName: "pump",
    protocol: "mqtt" satisfies ProtocolName,
    deviceName,
    browsePath: "area/line/pump-001",
    endpoint: { host: "127.0.0.1", port: 1883 },
    properties: [],
    tags: [
      {
        name: "rpm",
        tagName: "rpm",
        valueType: "float32",
        properties: [],
        unsPath: "area/line/pump-001/rpm",
        access: "read",
      },
    ],
  };
  return { devices: [device], models: [], assets: [] };
}

function createApplyOptions(scope: readonly ("devices" | "models" | "assets")[]): ApplyOptions {
  return {
    miravoId: "instance-a",
    templateId: "smart-factory",
    targetHost: "le.example.local",
    sourceHostname: "miravo.local",
    scope,
    filters: {},
    ifUnmanaged: "skip",
    dryRun: true,
  };
}

async function resolveTestDriver(name: string): Promise<{ ID: string; Name: string }> {
  const protocol = (["modbus", "opcua", "mqtt"] as const).find((p) => getDriverName(p) === name);
  return { ID: `driver-${protocol}`, Name: name };
}

function createHubMock(devices: readonly LEDevice[]): LEDeviceHub {
  return {
    async listDevices() {
      return devices;
    },
    resolveDriverByName: resolveTestDriver,
  } as unknown as LEDeviceHub;
}

function createDigitalTwinsMock(): LEDigitalTwins {
  return {
    async listModels() {
      return [];
    },
    async listInstances() {
      return [];
    },
  } as unknown as LEDigitalTwins;
}

function toOutputItems(items: readonly { Key: string; Value: string }[] | undefined) {
  return (items ?? []).map((item) => ({ Name: item.Key, Value: item.Value }));
}

function createReplaceFailureHub(
  operations: string[],
  variant: { readonly restoreId?: string; readonly restoreFails?: boolean } = {},
): LEDeviceHub {
  const restoreId = variant.restoreId ?? "dev-restored";
  return {
    async listDevices() {
      return [createManagedDevice("pump-001", "opcua")];
    },
    async resolveDriverByName() {
      return { ID: "driver-mqtt", Name: "MQTT Client" };
    },
    async listRegisters(deviceId: string) {
      operations.push(`listRegisters:${deviceId}`);
      return [
        {
          ID: "reg-old",
          DeviceID: deviceId,
          Name: "old-rpm",
          TagName: "rpm",
          ValueType: "float32",
          Properties: [],
          MetaData: [],
          Description: "",
        },
      ];
    },
    async createDevice(input: Parameters<LEDeviceHub["createDevice"]>[0]) {
      operations.push(`createDevice:${input.Name}`);
      const isPending = input.Name.includes("__pending_");
      if (!isPending && variant.restoreFails) {
        throw new Error("LE rejected device recreate");
      }
      return {
        ID: isPending ? "dev-temp" : restoreId,
        Name: input.Name,
        DriverID: input.DriverID,
        Properties: toOutputItems(input.Properties),
        MetaData: toOutputItems(input.MetaData),
        Description: input.Description ?? "",
      };
    },
    async createRegisters(registers: Parameters<LEDeviceHub["createRegisters"]>[0]) {
      operations.push(`createRegisters:${registers[0]?.DeviceID ?? "none"}`);
      return registers.map((reg, index) => ({
        ID: `reg-new-${index}`,
        DeviceID: reg.DeviceID,
        Name: reg.Name,
        TagName: reg.TagName,
        ValueType: reg.ValueType,
        Properties: toOutputItems(reg.Properties),
        MetaData: toOutputItems(reg.MetaData),
        Description: reg.Description ?? "",
      }));
    },
    async deleteDevices(ids: readonly string[]) {
      operations.push(`deleteDevices:${ids.join(",")}`);
    },
    async updateDevice() {
      operations.push("updateDevice:fails");
      throw new Error("LE rejected device rename");
    },
  } as unknown as LEDeviceHub;
}

function createUnmanagedDevice(name: string): LEDevice {
  return {
    ID: "dev-1",
    Name: name,
    DriverID: "driver-1",
    Properties: [],
    MetaData: [{ Name: "owner", Value: "external" }],
    Description: "External device",
  };
}

function createManagedDevice(name: string, protocol: ProtocolName): LEDevice {
  return {
    ID: "dev-1",
    Name: name,
    DriverID: `driver-${protocol}`,
    Properties: [],
    MetaData: [{ Name: "miravo", Value: "instance-a:smart-factory:pump-001" }],
    Description: "Miravo managed device",
  };
}

describe("buildApplyPlan protocol change handling", () => {
  test("emits replace when managed device protocol changes", async () => {
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    const hub = createHubMock([createManagedDevice("pump-001", "opcua")]);
    const dt = createDigitalTwinsMock();

    const { plan } = await buildApplyPlan(hub, dt, desired, opts);

    const entry = plan.entries.find((e) => e.resourceType === "device");
    expect(entry?.action).toBe("replace");
    expect(entry?.protocol).toBe("mqtt");
  });

  test("emits update when managed device protocol is unchanged", async () => {
    const desired = createDesiredState("pump-001"); // mqtt
    const opts = createApplyOptions(["devices"]);
    const hub = createHubMock([createManagedDevice("pump-001", "mqtt")]);
    const dt = createDigitalTwinsMock();

    const { plan } = await buildApplyPlan(hub, dt, desired, opts);

    const entry = plan.entries.find((e) => e.resourceType === "device");
    expect(entry?.action).toBe("update");
  });

  test("blocks replace when new protocol driver is not found on LE", async () => {
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    const hub: LEDeviceHub = {
      async listDevices() {
        return [createManagedDevice("pump-001", "opcua")];
      },
      async resolveDriverByName() {
        throw new Error("driver not found");
      },
    } as unknown as LEDeviceHub;
    const dt = createDigitalTwinsMock();

    const { plan } = await buildApplyPlan(hub, dt, desired, opts);

    const entry = plan.entries.find((e) => e.resourceType === "device");
    expect(entry?.action).toBe("blocked");
  });
});

describe("buildApplyPlan unmanaged device handling", () => {
  test("skips device planning when unmanaged device is skipped with --if-unmanaged=skip", async () => {
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    const hub = createHubMock([createUnmanagedDevice("pump-001")]);
    const dt = createDigitalTwinsMock();

    const { plan } = await buildApplyPlan(hub, dt, desired, opts);

    expect(plan.entries.find((entry) => entry.resourceType === "device")).toBeUndefined();
  });

  test("blocks device for unmanaged device when policy is fail", async () => {
    const desired = createDesiredState("pump-001");
    const opts = { ...createApplyOptions(["devices"]), ifUnmanaged: "fail" as const };
    const hub = createHubMock([createUnmanagedDevice("pump-001")]);
    const dt = createDigitalTwinsMock();

    const { plan } = await buildApplyPlan(hub, dt, desired, opts);

    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({
      action: "blocked",
      resourceType: "device",
      name: "pump-001",
    });
  });
});

describe("buildApplyPlan model handling", () => {
  test("passes operation abort signal into discovery calls", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [{ name: "PUMP", leDtJson: { model: true } }],
      assets: [],
    };
    const ac = new AbortController();
    const opts: ApplyOptions = { ...createApplyOptions(["models"]), signal: ac.signal };
    const hub = createHubMock([]);
    let observedSignal: AbortSignal | undefined;

    const dt: LEDigitalTwins = {
      async listModels(options?: { readonly signal?: AbortSignal }) {
        observedSignal = options?.signal;
        return [];
      },
      async listInstances() {
        return [];
      },
    } as unknown as LEDigitalTwins;

    await buildApplyPlan(hub, dt, desired, opts);

    expect(observedSignal).toBe(ac.signal);
  });

  test("throws when ListInstances fails during apply discovery", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [],
      assets: [
        {
          assetId: "pump-001",
          modelName: "pump",
          dtInstanceName: "pump-001",
          dtModelName: "PUMP",
          boundDeviceName: "pump-001",
          browsePath: "area/line/pump-001",
          areaName: "area",
          lineName: "line",
        },
      ],
    };
    const opts = createApplyOptions(["assets"]);
    const hub = createHubMock([]);
    const dt: LEDigitalTwins = {
      async listModels() {
        return [];
      },
      async listInstances() {
        throw new Error("LE offline");
      },
    } as unknown as LEDigitalTwins;

    await expect(buildApplyPlan(hub, dt, desired, opts)).rejects.toThrow(MiravoError);
  });

  test("blocks model update when LE has duplicate model names", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [{ name: "AC-INDUCTION-MOTOR", leDtJson: { mock: true } }],
      assets: [],
    };
    const opts = createApplyOptions(["models"]);
    const hub = createHubMock([]);
    const dt: LEDigitalTwins = {
      async listModels() {
        return [
          {
            ID: "model-1",
            Name: "AC-INDUCTION-MOTOR",
            Description: "",
            Version: 1,
          },
          {
            ID: "model-2",
            Name: "AC-INDUCTION-MOTOR",
            Description: "",
            Version: 1,
          },
        ];
      },
      async listInstances() {
        return [];
      },
    } as unknown as LEDigitalTwins;

    const { plan } = await buildApplyPlan(hub, dt, desired, opts);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({
      action: "blocked",
      resourceType: "model",
      name: "AC-INDUCTION-MOTOR",
    });
    expect(plan.entries[0]?.blockReason).toContain("duplicate DT models");
  });
});

describe("buildApplyPlan unmanaged asset handling", () => {
  function createDesiredAssetState(): ApplyDesiredState {
    return {
      devices: [],
      models: [],
      assets: [
        {
          assetId: "pump-001",
          modelName: "pump",
          dtInstanceName: "pump-001",
          dtModelName: "PUMP",
          boundDeviceName: "pump-001",
          browsePath: "area/line/pump-001",
          areaName: "area",
          lineName: "line",
        },
      ],
    };
  }

  function createExistingInstanceDT(): LEDigitalTwins {
    return {
      async listModels() {
        return [{ ID: "model-1", Name: "PUMP", Description: "", Version: 1 }];
      },
      async listInstances() {
        return [
          {
            ID: "inst-1",
            ModelID: "model-1",
            Name: "pump-001",
            Topic: "digitaltwins.PUMP.pump-001",
            Interval: 1,
            FlatHierarchy: null,
            Version: 1,
          },
        ];
      },
      async listStaticAttributes() {
        throw new Error("permission denied");
      },
    } as unknown as LEDigitalTwins;
  }

  test("fails when ownership cannot be read and --if-unmanaged=fail", async () => {
    const opts = { ...createApplyOptions(["assets"]), ifUnmanaged: "fail" as const };

    await expect(
      buildApplyPlan(
        createHubMock([]),
        createExistingInstanceDT(),
        createDesiredAssetState(),
        opts,
      ),
    ).rejects.toThrow(MiravoError);
  });

  test("skips update when ownership cannot be read and --if-unmanaged=skip", async () => {
    const progress: string[] = [];
    const opts: ApplyOptions = {
      ...createApplyOptions(["assets"]),
      ifUnmanaged: "skip",
      onProgress: (msg) => progress.push(msg),
    };

    const { plan } = await buildApplyPlan(
      createHubMock([]),
      createExistingInstanceDT(),
      createDesiredAssetState(),
      opts,
    );

    expect(plan.entries).toHaveLength(0);
    expect(progress.some((msg) => msg.includes("ownership unknown"))).toBe(true);
    expect(progress.some((msg) => msg.includes("Skipping asset pump-001"))).toBe(true);
  });
});

describe("executePlan device replacement", () => {
  test("stages replacement device and registers before deleting the old device", async () => {
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    const operations: string[] = [];

    const hub: LEDeviceHub = {
      async listDevices() {
        return [createManagedDevice("pump-001", "opcua")];
      },
      async resolveDriverByName() {
        return { ID: "driver-mqtt", Name: "MQTT Client" };
      },
      async listRegisters(deviceId: string) {
        operations.push(`listRegisters:${deviceId}`);
        return [
          {
            ID: "reg-old",
            DeviceID: deviceId,
            Name: "old-rpm",
            TagName: "rpm",
            ValueType: "float32",
            Properties: [],
            MetaData: [],
            Description: "",
          },
        ];
      },
      async createDevice(input: Parameters<LEDeviceHub["createDevice"]>[0]) {
        operations.push(`createDevice:${input.Name}`);
        return {
          ID: input.Name.includes("__pending_") ? "dev-temp" : "dev-created",
          Name: input.Name,
          DriverID: input.DriverID,
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
      async createRegisters(registers: Parameters<LEDeviceHub["createRegisters"]>[0]) {
        operations.push(`createRegisters:${registers[0]?.DeviceID ?? "none"}`);
        return registers.map((reg, index) => ({
          ID: `reg-new-${index}`,
          DeviceID: reg.DeviceID,
          Name: reg.Name,
          TagName: reg.TagName,
          ValueType: reg.ValueType,
          Properties: toOutputItems(reg.Properties),
          MetaData: toOutputItems(reg.MetaData),
          Description: reg.Description ?? "",
        }));
      },
      async deleteDevices(ids: readonly string[]) {
        operations.push(`deleteDevices:${ids.join(",")}`);
      },
      async updateDevice(input: Parameters<LEDeviceHub["updateDevice"]>[0]) {
        operations.push(`updateDevice:${input.ID}:${input.Name}`);
        return {
          ID: input.ID,
          Name: input.Name,
          DriverID: "driver-mqtt",
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    const deleteOldIndex = operations.indexOf("deleteDevices:dev-1");
    expect(result.failed).toBe(0);
    expect(
      operations.findIndex((op) => op.startsWith("createDevice:pump-001__pending_")),
    ).toBeLessThan(deleteOldIndex);
    expect(operations.indexOf("createRegisters:dev-temp")).toBeLessThan(deleteOldIndex);
    expect(operations.indexOf("updateDevice:dev-temp:pump-001")).toBeGreaterThan(deleteOldIndex);
  });

  test("clears existing registers before recreating updated registers", async () => {
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    const operations: string[] = [];

    const hub: LEDeviceHub = {
      resolveDriverByName: resolveTestDriver,
      async listDevices() {
        return [createManagedDevice("pump-001", "mqtt")];
      },
      async listRegisters(deviceId: string) {
        operations.push(`listRegisters:${deviceId}`);
        return [
          {
            ID: "reg-existing",
            DeviceID: deviceId,
            Name: "rpm",
            TagName: "rpm",
            ValueType: "float32",
            Properties: [],
            MetaData: [],
            Description: "archived",
          },
        ];
      },
      async updateDevice(input: Parameters<LEDeviceHub["updateDevice"]>[0]) {
        operations.push(`updateDevice:${input.ID}`);
        return {
          ID: input.ID,
          Name: input.Name,
          DriverID: "driver-mqtt",
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
      async deleteDeviceRegisters(deviceId: string) {
        operations.push(`deleteDeviceRegisters:${deviceId}`);
      },
      async createRegisters(registers: Parameters<LEDeviceHub["createRegisters"]>[0]) {
        operations.push(`createRegisters:${registers[0]?.DeviceID ?? "none"}`);
        return registers.map((reg, index) => ({
          ID: `reg-new-${index}`,
          DeviceID: reg.DeviceID,
          Name: reg.Name,
          TagName: reg.TagName,
          ValueType: reg.ValueType,
          Properties: toOutputItems(reg.Properties),
          MetaData: toOutputItems(reg.MetaData),
          Description: reg.Description ?? "",
        }));
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    const listRegistersIndex = operations.indexOf("listRegisters:dev-1");
    const updateDeviceIndex = operations.indexOf("updateDevice:dev-1");
    const deleteRegistersIndex = operations.indexOf("deleteDeviceRegisters:dev-1");
    const createRegistersIndex = operations.indexOf("createRegisters:dev-1");

    expect(result.failed).toBe(0);
    expect(listRegistersIndex).toBeGreaterThanOrEqual(0);
    expect(updateDeviceIndex).toBeGreaterThan(listRegistersIndex);
    expect(deleteRegistersIndex).toBeGreaterThan(updateDeviceIndex);
    expect(createRegistersIndex).toBeGreaterThan(deleteRegistersIndex);
  });

  test("stops OPC UA driver before register churn so createRegisters does not hit the running-device rejection", async () => {
    using _sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = makeOpcuaPkiDesired();
    const opts = createApplyOptions(["devices"]);
    const operations: string[] = [];
    let driverRunning = true;

    const hub: LEDeviceHub = {
      resolveDriverByName: resolveTestDriver,
      async listDevices() {
        operations.push("listDevices");
        return [createManagedDevice("pump-001", "opcua")];
      },
      async listRegisters(deviceId: string) {
        operations.push(`listRegisters:${deviceId}`);
        return [];
      },
      async updateDevice(input: Parameters<LEDeviceHub["updateDevice"]>[0]) {
        operations.push(`updateDevice:${input.ID}`);
        return {
          ID: input.ID,
          Name: input.Name,
          DriverID: "driver-opcua",
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
      async deleteDeviceRegisters(deviceId: string) {
        operations.push(`deleteDeviceRegisters:${deviceId}`);
      },
      async createRegisters(registers: Parameters<LEDeviceHub["createRegisters"]>[0]) {
        operations.push(`createRegisters:${registers[0]?.DeviceID ?? "none"}`);
        // Simulates LE rejecting register churn while the OPC UA driver is
        // still running with "Failed to start device. device already started".
        if (driverRunning) {
          throw new Error(
            "LE GraphQL error from /devicehub/v2: Failed to start device. device already started",
          );
        }
        return registers.map((reg, index) => ({
          ID: `reg-new-${index}`,
          DeviceID: reg.DeviceID,
          Name: reg.Name,
          TagName: reg.TagName,
          ValueType: reg.ValueType,
          Properties: toOutputItems(reg.Properties),
          MetaData: toOutputItems(reg.MetaData),
          Description: reg.Description ?? "",
        }));
      },
      async stopDevices(ids: readonly string[]) {
        operations.push(`stopDevices:${ids.join(",")}`);
        driverRunning = false;
      },
      async startDevices(ids: readonly string[]) {
        operations.push(`startDevices:${ids.join(",")}`);
        driverRunning = true;
      },
      async downloadDeviceLog() {
        return "INFO: OPC UA session opened";
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    const stopIdx = operations.indexOf("stopDevices:dev-1");
    const deleteIdx = operations.indexOf("deleteDeviceRegisters:dev-1");
    const createIdx = operations.indexOf("createRegisters:dev-1");
    const startIdx = operations.indexOf("startDevices:dev-1");
    expect(stopIdx).toBeGreaterThanOrEqual(0);
    expect(stopIdx).toBeLessThan(deleteIdx);
    expect(deleteIdx).toBeLessThan(createIdx);
    expect(createIdx).toBeLessThan(startIdx);
  });

  test("restores original device when swap update fails", async () => {
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    const operations: string[] = [];
    const hub = createReplaceFailureHub(operations);

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(result.applied).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.failedEntries[0]?.error ?? "").toContain("old device was restored");

    const swapAttempt = operations.indexOf("updateDevice:fails");
    expect(swapAttempt).toBeGreaterThanOrEqual(0);
    const restoreCreate = operations.findIndex(
      (op, idx) => idx > swapAttempt && op === "createDevice:pump-001",
    );
    expect(restoreCreate).toBeGreaterThan(swapAttempt);
    expect(operations.indexOf("createRegisters:dev-restored")).toBeGreaterThan(restoreCreate);
    expect(operations.indexOf("deleteDevices:dev-temp")).toBeGreaterThan(swapAttempt);
  });

  test("surfaces rollback failure when restore createDevice also fails", async () => {
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    const operations: string[] = [];
    const hub = createReplaceFailureHub(operations, { restoreFails: true });

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(result.applied).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.failedEntries[0]?.error ?? "").toContain("rollback failed");
    expect(operations).toContain("updateDevice:fails");
    expect(operations).toContain("createDevice:pump-001");
  });

  test("heals OPC UA PKI race by cycling Stop→Start until the driver loads PKI", async () => {
    using sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = makeOpcuaPkiDesired();
    const opts = createApplyOptions(["devices"]);
    const operations: string[] = [];
    let logCalls = 0;
    const hub: LEDeviceHub = {
      async listDevices() {
        operations.push("listDevices");
        return [];
      },
      async resolveDriverByName() {
        return { ID: "driver-opcua", Name: "OPC UA Client Advanced" };
      },
      async createDevice(input: Parameters<LEDeviceHub["createDevice"]>[0]) {
        operations.push(`createDevice:${input.Name}`);
        return {
          ID: "dev-created",
          Name: input.Name,
          DriverID: input.DriverID,
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
      async createRegisters(registers: Parameters<LEDeviceHub["createRegisters"]>[0]) {
        operations.push(`createRegisters:${registers[0]?.DeviceID ?? "none"}`);
        return registers.map((reg, index) => ({
          ID: `reg-new-${index}`,
          DeviceID: reg.DeviceID,
          Name: reg.Name,
          TagName: reg.TagName,
          ValueType: reg.ValueType,
          Properties: toOutputItems(reg.Properties),
          MetaData: toOutputItems(reg.MetaData),
          Description: reg.Description ?? "",
        }));
      },
      async startDevices(ids: readonly string[]) {
        operations.push(`startDevices:${ids.join(",")}`);
      },
      async stopDevices(ids: readonly string[]) {
        operations.push(`stopDevices:${ids.join(",")}`);
      },
      async downloadDeviceLog() {
        logCalls++;
        // First two cycles: driver still stopped (PKI race); third: running.
        if (logCalls <= 2) {
          throw new Error("LE GraphQL error from /devicehub/v2: device not found");
        }
        return "INFO: OPC UA session opened";
      },
      async deleteDevices(ids: readonly string[]) {
        operations.push(`deleteDevices:${ids.join(",")}`);
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(operations).toEqual([
      "listDevices",
      "createDevice:pump-001",
      "createRegisters:dev-created",
      "startDevices:dev-created",
      "stopDevices:dev-created",
      "startDevices:dev-created",
      "stopDevices:dev-created",
      "startDevices:dev-created",
    ]);
    expect(logCalls).toBe(3);
    expect(sleepSpy).toHaveBeenCalled();
  });

  test("treats stale PKI fragment in driver log as healthy (driver running)", async () => {
    using _sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = makeOpcuaPkiDesired();
    const opts = createApplyOptions(["devices"]);
    let logCalls = 0;
    const hub: LEDeviceHub = {
      async listDevices() {
        return [];
      },
      async resolveDriverByName() {
        return { ID: "driver-opcua", Name: "OPC UA Client Advanced" };
      },
      async createDevice(input: Parameters<LEDeviceHub["createDevice"]>[0]) {
        return {
          ID: "dev-created",
          Name: input.Name,
          DriverID: input.DriverID,
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
      async createRegisters(registers: Parameters<LEDeviceHub["createRegisters"]>[0]) {
        return registers.map((reg, index) => ({
          ID: `reg-new-${index}`,
          DeviceID: reg.DeviceID,
          Name: reg.Name,
          TagName: reg.TagName,
          ValueType: reg.ValueType,
          Properties: toOutputItems(reg.Properties),
          MetaData: toOutputItems(reg.MetaData),
          Description: reg.Description ?? "",
        }));
      },
      async startDevices() {},
      async stopDevices() {},
      async downloadDeviceLog() {
        logCalls++;
        // Driver running, but log buffer carries an old PKI line from a
        // previous failed start. New code must not treat this as a failure.
        return `WARN: ${PKI_LOG_FRAGMENT}\nINFO: OPC UA session opened`;
      },
      async deleteDevices() {},
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(logCalls).toBe(1);
  });

  test("keeps newly created device and warns when DeviceHub keeps reporting it stopped", async () => {
    using sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = makeOpcuaPkiDesired();
    const warnings: string[] = [];
    const opts = {
      ...createApplyOptions(["devices"]),
      onProgress: (msg: string) => {
        if (msg.startsWith("⚠")) warnings.push(msg);
      },
    };
    const operations: string[] = [];
    const hub: LEDeviceHub = {
      async listDevices() {
        operations.push("listDevices");
        return [];
      },
      async resolveDriverByName() {
        return { ID: "driver-opcua", Name: "OPC UA Client Advanced" };
      },
      async createDevice(input: Parameters<LEDeviceHub["createDevice"]>[0]) {
        operations.push(`createDevice:${input.Name}`);
        return {
          ID: "dev-created",
          Name: input.Name,
          DriverID: input.DriverID,
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
      async createRegisters(registers: Parameters<LEDeviceHub["createRegisters"]>[0]) {
        operations.push(`createRegisters:${registers[0]?.DeviceID ?? "none"}`);
        return registers.map((reg, index) => ({
          ID: `reg-new-${index}`,
          DeviceID: reg.DeviceID,
          Name: reg.Name,
          TagName: reg.TagName,
          ValueType: reg.ValueType,
          Properties: toOutputItems(reg.Properties),
          MetaData: toOutputItems(reg.MetaData),
          Description: reg.Description ?? "",
        }));
      },
      async startDevices(ids: readonly string[]) {
        operations.push(`startDevices:${ids.join(",")}`);
      },
      async stopDevices(ids: readonly string[]) {
        operations.push(`stopDevices:${ids.join(",")}`);
      },
      async downloadDeviceLog() {
        throw new Error("LE GraphQL error from /devicehub/v2: device not found");
      },
      async deleteDevices(ids: readonly string[]) {
        operations.push(`deleteDevices:${ids.join(",")}`);
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    // Config landed on LE (registers + device), so apply succeeds. The driver
    // not starting is surfaced as a warning, not a failure — we don't delete
    // committed work over a runtime concern.
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(operations).not.toContain("deleteDevices:dev-created");
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain("driver did not start cleanly");
    const startCalls = operations.filter((op) => op.startsWith("startDevices:")).length;
    const stopCalls = operations.filter((op) => op.startsWith("stopDevices:")).length;
    expect(startCalls).toBe(5);
    expect(stopCalls).toBe(4);
    expect(sleepSpy).toHaveBeenCalled();
  });
});

describe("executePlan per-entry retry on transient transport errors", () => {
  test("retries createDevice on 503 and succeeds on second attempt", async () => {
    using sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    let createCalls = 0;
    const hub: LEDeviceHub = {
      async listDevices() {
        return [];
      },
      async resolveDriverByName() {
        return { ID: "driver-mqtt", Name: "MQTT" };
      },
      async createDevice(input: Parameters<LEDeviceHub["createDevice"]>[0]) {
        createCalls++;
        if (createCalls === 1) {
          throw new LEClientError(
            "LE /devicehub/v2 returned 503: bad gateway",
            "retry",
            "/devicehub/v2",
            503,
          );
        }
        return {
          ID: "dev-created",
          Name: input.Name,
          DriverID: input.DriverID,
          Properties: toOutputItems(input.Properties),
          MetaData: toOutputItems(input.MetaData),
          Description: input.Description ?? "",
        };
      },
      async createRegisters() {
        return [];
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(createCalls).toBe(2);
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(sleepSpy).toHaveBeenCalled();
  });

  test("retries entry when 503 is wrapped in MiravoError by execDevice rollback path", async () => {
    using _sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    let createCalls = 0;
    let registerFails = true;
    const hub: LEDeviceHub = {
      ...createHubMock([]),
      async createDevice(input: Parameters<LEDeviceHub["createDevice"]>[0]) {
        createCalls++;
        return { ...createManagedDevice(input.Name, "mqtt"), ID: `dev-created-${createCalls}` };
      },
      async createRegisters() {
        if (registerFails) {
          registerFails = false;
          throw new LEClientError("service unavailable", "retry", "/devicehub/v2", 503);
        }
        return [];
      },
      async deleteDevices() {},
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(createCalls).toBe(2);
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
  });

  test("does not retry non-transport errors (4xx, schema, validation)", async () => {
    using _sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    let createCalls = 0;
    const hub: LEDeviceHub = {
      async listDevices() {
        return [];
      },
      async resolveDriverByName() {
        return { ID: "driver-mqtt", Name: "MQTT" };
      },
      async createDevice() {
        createCalls++;
        throw new LEClientError(
          "LE /devicehub/v2 returned 400: invalid input",
          "fix payload",
          "/devicehub/v2",
          400,
        );
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(createCalls).toBe(1);
    expect(result.applied).toBe(0);
    expect(result.failed).toBe(1);
  });

  test("gives up after 3 attempts when transport error keeps recurring", async () => {
    using _sleepSpy = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    const desired = createDesiredState("pump-001");
    const opts = createApplyOptions(["devices"]);
    let createCalls = 0;
    const hub: LEDeviceHub = {
      async listDevices() {
        return [];
      },
      async resolveDriverByName() {
        return { ID: "driver-mqtt", Name: "MQTT" };
      },
      async createDevice() {
        createCalls++;
        throw new LEClientError(
          "LE /devicehub/v2 request failed: ECONNRESET",
          "retry",
          "/devicehub/v2",
        );
      },
    } as unknown as LEDeviceHub;

    const { plan, snapshot } = await buildApplyPlan(hub, createDigitalTwinsMock(), desired, opts);
    const result = await executePlan(hub, createDigitalTwinsMock(), plan, desired, opts, snapshot);

    expect(createCalls).toBe(3);
    expect(result.applied).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.failedEntries[0]?.error ?? "").toContain("ECONNRESET");
  });
});

const PKI_LOG_FRAGMENT = "Could not load certificate or private key from PKI";

function makeOpcuaPkiDesired(): ApplyDesiredState {
  return {
    devices: [
      {
        assetId: "pump-001",
        modelName: "pump",
        protocol: "opcua" satisfies ProtocolName,
        deviceName: "pump-001",
        browsePath: "area/line/pump-001",
        endpoint: { host: "127.0.0.1", port: 4840 },
        properties: [],
        tags: [
          {
            name: "rpm",
            tagName: "rpm",
            valueType: "float32",
            properties: [],
            unsPath: "area/line/pump-001/rpm",
            access: "read",
          },
        ],
      },
    ],
    models: [],
    assets: [],
  };
}

describe("executePlan model idempotency", () => {
  test("model create resolves markers in imported DT JSON", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [
        {
          name: "PUMP",
          leDtJson: [
            {
              dynamicAttributes: [
                { name: "flow", unit: "m^3/h", dataType: "float" },
                { name: "running", unit: "%", dataType: "bool" },
                { name: "meta", unit: "", dataType: "json" },
              ],
              staticAttributes: [
                { key: "miravo", value: "__miravo_placeholder__" },
                { key: "uns_path", value: "__miravo_placeholder__" },
              ],
            },
          ],
        },
      ],
      assets: [],
    };
    const opts = createApplyOptions(["models"]);
    const hub = createHubMock([]);
    const importedPayloads: unknown[] = [];

    const dt: LEDigitalTwins = {
      async listModels() {
        return [];
      },
      async listInstances() {
        return [];
      },
      async importModel(payload: unknown) {
        importedPayloads.push(payload);
        return true;
      },
    } as unknown as LEDigitalTwins;

    const { plan, snapshot } = await buildApplyPlan(hub, dt, desired, opts);
    expect(plan.entries[0]?.action).toBe("create");

    const result = await executePlan(hub, dt, plan, desired, opts, snapshot);

    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(importedPayloads).toHaveLength(1);
    expect(importedPayloads[0]).toEqual([
      {
        dynamicAttributes: [
          { name: "flow", unit: "m3h", dataType: "number" },
          { name: "running", unit: "", dataType: "boolean" },
          { name: "meta", unit: "", dataType: "json" },
        ],
        staticAttributes: [
          { key: "miravo", value: "instance-a:smart-factory" },
          { key: "uns_path", value: "__miravo_placeholder__" },
        ],
      },
    ]);
  });

  test("existing single model is a noop and does not import again", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [
        {
          name: "PUMP",
          leDtJson: [
            {
              dynamicAttributes: [
                {
                  name: "flow",
                  unit: "m^3/h",
                  dataType: "json",
                  topicExpression: "devicehub.alias.{device}.flow",
                  skipParentKey: true,
                },
              ],
            },
          ],
        },
      ],
      assets: [],
    };
    const opts = createApplyOptions(["models"]);
    const hub = createHubMock([]);
    let importCalled = false;

    const dt: LEDigitalTwins = {
      async listModels() {
        return [{ ID: "existing-model-1", Name: "PUMP", Description: "", Version: 1 }];
      },
      async listInstances() {
        return [];
      },
      async listStaticAttributes() {
        return [];
      },
      async listDynamicAttributes(modelId: string) {
        expect(modelId).toBe("existing-model-1");
        return [
          {
            name: "flow",
            unit: "m3h",
            dataType: "json",
            topicExpression: "devicehub.alias.{device}.flow",
            skipParentKey: true,
          },
        ];
      },
      async importModel() {
        importCalled = true;
        return true;
      },
    } as unknown as LEDigitalTwins;

    const { plan, snapshot } = await buildApplyPlan(hub, dt, desired, opts);
    expect(plan.entries[0]?.action).toBe("noop");
    expect(plan.entries[0]?.detail).toContain("existing model unchanged");

    const result = await executePlan(hub, dt, plan, desired, opts, snapshot);

    expect(result.applied).toBe(0);
    expect(result.failed).toBe(0);
    expect(importCalled).toBe(false);
  });

  test("passes operation abort signal into LE mutations", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [{ name: "PUMP", leDtJson: { model: true } }],
      assets: [],
    };
    const ac = new AbortController();
    const opts: ApplyOptions = { ...createApplyOptions(["models"]), signal: ac.signal };
    const hub = createHubMock([]);
    let observedSignal: AbortSignal | undefined;

    const dt: LEDigitalTwins = {
      async listModels() {
        return [];
      },
      async listInstances() {
        return [];
      },
      async importModel(_payload: unknown, options?: { readonly signal?: AbortSignal }) {
        observedSignal = options?.signal;
        return true;
      },
    } as unknown as LEDigitalTwins;

    const { plan, snapshot } = await buildApplyPlan(hub, dt, desired, opts);
    const result = await executePlan(hub, dt, plan, desired, opts, snapshot);

    expect(result.failed).toBe(0);
    expect(observedSignal).toBe(ac.signal);
  });
});

describe("executePlan marker failure accounting", () => {
  test("updates asset markers through transactional asset update", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [
        {
          name: "HOT-WATER-BOILER",
          leDtJson: { model: "payload" },
        },
      ],
      assets: [
        {
          assetId: "boiler-qa-001",
          modelName: "hot-water-boiler",
          dtInstanceName: "boiler-qa-001",
          dtModelName: "HOT-WATER-BOILER",
          boundDeviceName: "boiler-qa-001",
          browsePath: "area/line/boiler-qa-001",
          areaName: "area",
          lineName: "line",
        },
      ],
    };
    const opts = createApplyOptions(["models", "assets"]);
    const hub = createHubMock([]);
    const staticAttrCreates: TestStaticAttributeWrite[][] = [];
    const assetStaticAttrUpdates: {
      assetId: string;
      attrs: TestInstanceStaticAttributeUpdate[];
    }[] = [];

    const dt: LEDigitalTwins = {
      async listModels() {
        return [
          {
            ID: "model-created",
            Name: "HOT-WATER-BOILER",
            Description: "",
            Version: 1,
          },
        ];
      },
      async listInstances() {
        return [];
      },
      async importModel() {
        return true;
      },
      async createStaticAttributes(attrs: readonly TestStaticAttributeWrite[]) {
        staticAttrCreates.push([...attrs]);
        return [];
      },
      async listStaticAttributes(opts: { modelId?: string; instanceId?: string }) {
        if (opts.instanceId === "inst-created") {
          return [
            {
              ID: "attr-miravo",
              ModelID: "00000000-0000-0000-0000-000000000000",
              InstanceID: "inst-created",
              Key: "miravo",
              Value: "__miravo_placeholder__",
            },
            {
              ID: "attr-uns-path",
              ModelID: "00000000-0000-0000-0000-000000000000",
              InstanceID: "inst-created",
              Key: "uns_path",
              Value: "__miravo_placeholder__",
            },
          ];
        }
        return [];
      },
      ...createInstanceRuntimeMethods(),
      async updateInstanceStaticAttributes(
        assetId: string,
        attrs: readonly TestInstanceStaticAttributeUpdate[],
      ) {
        assetStaticAttrUpdates.push({ assetId: assetId, attrs: [...attrs] });
      },
    } as unknown as LEDigitalTwins;

    const { plan, snapshot } = await buildApplyPlan(hub, dt, desired, opts);
    const result = await executePlan(hub, dt, plan, desired, opts, snapshot);

    expect(result.applied).toBe(2);
    expect(result.failed).toBe(0);
    expect(staticAttrCreates).toHaveLength(0);
    expect(assetStaticAttrUpdates).toHaveLength(1);
    expect(assetStaticAttrUpdates[0]?.assetId).toBe("inst-created");
    expect(assetStaticAttrUpdates[0]?.attrs).toEqual([
      {
        ID: "attr-miravo",
        ModelID: "00000000-0000-0000-0000-000000000000",
        InstanceID: "inst-created",
        Key: "miravo",
        Value: "instance-a:smart-factory:boiler-qa-001",
      },
      {
        ID: "attr-uns-path",
        ModelID: "00000000-0000-0000-0000-000000000000",
        InstanceID: "inst-created",
        Key: "uns_path",
        Value: "area/line/boiler-qa-001",
      },
    ]);
  });

  test("returns partial failure when asset placeholder attrs are missing", async () => {
    const desired: ApplyDesiredState = {
      devices: [],
      models: [{ name: "HOT-WATER-BOILER", leDtJson: { model: "payload" } }],
      assets: [
        {
          assetId: "boiler-qa-001",
          modelName: "hot-water-boiler",
          dtInstanceName: "boiler-qa-001",
          dtModelName: "HOT-WATER-BOILER",
          boundDeviceName: "boiler-qa-001",
          browsePath: "area/line/boiler-qa-001",
          areaName: "area",
          lineName: "line",
        },
      ],
    };
    const opts = createApplyOptions(["models", "assets"]);
    const hub = createHubMock([]);

    const dt: LEDigitalTwins = {
      async listModels() {
        return [
          {
            ID: "model-created",
            Name: "HOT-WATER-BOILER",
            Description: "",
            Version: 1,
          },
        ];
      },
      async listInstances() {
        return [];
      },
      async importModel() {
        return true;
      },
      async createStaticAttributes() {
        return [];
      },
      async listStaticAttributes() {
        return [];
      },
      ...createInstanceRuntimeMethods(),
    } as unknown as LEDigitalTwins;

    const { plan, snapshot } = await buildApplyPlan(hub, dt, desired, opts);
    const result = await executePlan(hub, dt, plan, desired, opts, snapshot);

    expect(result.applied).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.error).toBeUndefined();
  });
});

describe("buildApplyPlan unchanged resources", () => {
  const MANAGED_META = [
    { Name: "miravo", Value: "instance-a:smart-factory:pump-001" },
    { Name: "uns_path", Value: "area/line/pump-001" },
  ];
  const MATCHING_REGISTER = {
    ID: "reg-1",
    DeviceID: "dev-1",
    Name: "rpm",
    TagName: "rpm",
    ValueType: "float32",
    Properties: [],
    MetaData: [
      { Name: "uns_path", Value: "area/line/pump-001/rpm" },
      { Name: "model", Value: "pump" },
      { Name: "asset", Value: "pump-001" },
      { Name: "access", Value: "read" },
      { Name: "LE_ADDED", Value: "default" },
    ],
    Description: "",
  };

  function existingDevice(overrides: Partial<LEDevice> = {}): LEDevice {
    return {
      ID: "dev-1",
      Name: "pump-001",
      DriverID: "driver-mqtt",
      Properties: [{ Name: "LE_ADDED", Value: "default" }],
      MetaData: MANAGED_META,
      Description: "",
      ...overrides,
    };
  }

  function hubWith(device: LEDevice, registers: readonly (typeof MATCHING_REGISTER)[]) {
    return {
      ...createHubMock([device]),
      async listRegisters() {
        return registers;
      },
    } as unknown as LEDeviceHub;
  }

  test("plans NOOP for a device whose settings, markers and registers already match", async () => {
    const { plan } = await buildApplyPlan(
      hubWith(existingDevice(), [MATCHING_REGISTER]),
      createDigitalTwinsMock(),
      createDesiredState("pump-001"),
      createApplyOptions(["devices"]),
    );

    expect(plan.entries.map((e) => `${e.action}:${e.resourceType}:${e.name}`)).toEqual([
      "noop:device:pump-001",
    ]);
  });

  const drifts: readonly {
    readonly name: string;
    readonly device?: Partial<LEDevice>;
    readonly registers?: readonly (typeof MATCHING_REGISTER)[];
  }[] = [
    {
      name: "a device setting differs",
      device: { Properties: [{ Name: "Address", Value: "stale-host" }] },
    },
    {
      name: "a device marker differs",
      device: {
        MetaData: MANAGED_META.map((m) =>
          m.Name === "uns_path" ? { ...m, Value: "old/path" } : m,
        ),
      },
    },
    {
      name: "a register value type differs",
      registers: [{ ...MATCHING_REGISTER, ValueType: "string" }],
    },
    { name: "a register is missing", registers: [] },
    {
      name: "LE holds an extra register",
      registers: [MATCHING_REGISTER, { ...MATCHING_REGISTER, ID: "reg-2", TagName: "extra" }],
    },
  ];

  for (const drift of drifts) {
    test(`plans UPDATE when ${drift.name}`, async () => {
      const desired = createDesiredState("pump-001");
      const withProperty: ApplyDesiredState =
        drift.device?.Properties === undefined
          ? desired
          : {
              ...desired,
              devices: desired.devices.map((d) => ({
                ...d,
                properties: [{ Key: "Address", Value: "miravo.local" }],
              })),
            };

      const { plan } = await buildApplyPlan(
        hubWith(existingDevice(drift.device), drift.registers ?? [MATCHING_REGISTER]),
        createDigitalTwinsMock(),
        withProperty,
        createApplyOptions(["devices"]),
      );

      expect(plan.entries[0]?.action).toBe("update");
    });
  }

  const ASSET: ApplyDesiredState["assets"][number] = {
    assetId: "pump-001",
    modelName: "pump",
    dtInstanceName: "pump-001",
    dtModelName: "PUMP",
    boundDeviceName: "pump-001",
    browsePath: "area/line/pump-001",
    areaName: "area",
    lineName: "line",
  };

  function dtWith(instance: Partial<LEInstance>, deviceParam: string) {
    return {
      async listModels() {
        return [{ ID: "model-1", Name: "PUMP", Description: "", Version: 1 }];
      },
      async listInstances() {
        return [
          {
            ID: "inst-1",
            ModelID: "model-1",
            Name: "pump-001",
            Topic: "digitaltwins.PUMP.pump-001",
            Interval: 1,
            FlatHierarchy: null,
            Version: 1,
            ...instance,
          },
        ];
      },
      async listStaticAttributes() {
        return [
          { Key: "miravo", Value: "instance-a:smart-factory:pump-001" },
          { Key: "uns_path", Value: "area/line/pump-001" },
        ];
      },
      async listParameters() {
        return [{ ID: "p-1", OwnerID: "inst-1", Name: "device", Value: deviceParam }];
      },
    } as unknown as LEDigitalTwins;
  }

  async function assetActions(instance: Partial<LEInstance>, deviceParam: string) {
    const { plan } = await buildApplyPlan(
      createHubMock([]),
      dtWith(instance, deviceParam),
      { devices: [], models: [{ name: "PUMP", leDtJson: {} }], assets: [ASSET] },
      createApplyOptions(["models", "assets"]),
    );
    return plan.entries
      .filter((e) => e.resourceType === "asset" || e.resourceType === "param-sync")
      .map((e) => `${e.action}:${e.resourceType}`);
  }

  test("plans NOOP for a DT instance and parameter sync that already match", async () => {
    expect(await assetActions({}, "pump-001")).toEqual(["noop:asset", "noop:param-sync"]);
  });

  test("plans UPDATE only for the parameter sync when the bound device differs", async () => {
    expect(await assetActions({}, "other-device")).toEqual(["noop:asset", "update:param-sync"]);
  });

  test("plans UPDATE for a DT instance bound to another model or topic", async () => {
    expect(await assetActions({ ModelID: "model-old" }, "pump-001")).toEqual([
      "update:asset",
      "noop:param-sync",
    ]);
    expect(await assetActions({ Topic: "digitaltwins.OLD.pump-001" }, "pump-001")).toEqual([
      "update:asset",
      "noop:param-sync",
    ]);
  });

  test("executing an all-NOOP plan writes nothing and applies 0 resources", async () => {
    const desired: ApplyDesiredState = {
      ...createDesiredState("pump-001"),
      models: [{ name: "PUMP", leDtJson: {} }],
      assets: [ASSET],
    };
    const opts = createApplyOptions(["devices", "models", "assets"]);
    const writes: string[] = [];
    const hub = {
      ...hubWith(existingDevice(), [MATCHING_REGISTER]),
      async updateDevice() {
        writes.push("updateDevice");
      },
      async deleteDeviceRegisters() {
        writes.push("deleteDeviceRegisters");
      },
      async createRegisters() {
        writes.push("createRegisters");
        return [];
      },
    } as unknown as LEDeviceHub;
    const dt = {
      ...dtWith({}, "pump-001"),
      async updateInstance() {
        writes.push("updateInstance");
      },
      async setInstanceState() {
        writes.push("setInstanceState");
      },
      async setInstanceParameters() {
        writes.push("setInstanceParameters");
      },
      async importModel() {
        writes.push("importModel");
      },
    } as unknown as LEDigitalTwins;

    const { plan, snapshot } = await buildApplyPlan(hub, dt, desired, opts);
    expect(plan.entries.every((e) => e.action === "noop")).toBe(true);

    const result = await executePlan(hub, dt, plan, desired, { ...opts, dryRun: false }, snapshot);

    expect(writes).toEqual([]);
    expect(result.applied).toBe(0);
    expect(result.failed).toBe(0);
  });
});

describe("buildApplyPlan ownership of existing resources", () => {
  function ownedBy(device: LEDevice, marker: string): LEDevice {
    return {
      ...device,
      MetaData: device.MetaData.map((m) => (m.Name === "miravo" ? { ...m, Value: marker } : m)),
    };
  }

  test("blocks a device another Miravo instance applied, naming the owner", async () => {
    const foreign = ownedBy(
      createManagedDevice("pump-001", "mqtt"),
      "instance-b:smart-factory:pump-001",
    );
    const { plan } = await buildApplyPlan(
      createHubMock([foreign]),
      createDigitalTwinsMock(),
      createDesiredState("pump-001"),
      createApplyOptions(["devices"]),
    );
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ action: "blocked", resourceType: "device" });
    expect(plan.entries[0]?.blockReason).toContain(
      'belongs to template "smart-factory" of another Miravo instance (id instance-b)',
    );
    expect(plan.entries[0]?.blockReason).toContain("Fix:");
  });

  test("a foreign instance's device of another template names that template in the fix", async () => {
    const foreign = ownedBy(createManagedDevice("pump-001", "mqtt"), "instance-b:other:pump-001");
    const { plan } = await buildApplyPlan(
      createHubMock([foreign]),
      createDigitalTwinsMock(),
      createDesiredState("pump-001"),
      createApplyOptions(["devices"]),
    );
    expect(plan.entries[0]?.blockReason).toContain(
      'Fix: clean up template "other" on that instance, or clean up template "other" across all Miravo instances',
    );
  });

  test("blocks a device owned by another template of the same instance", async () => {
    const other = ownedBy(createManagedDevice("pump-001", "mqtt"), "instance-a:other:pump-001");
    const { plan } = await buildApplyPlan(
      createHubMock([other]),
      createDigitalTwinsMock(),
      createDesiredState("pump-001"),
      createApplyOptions(["devices"]),
    );
    expect(plan.entries[0]?.action).toBe("blocked");
    expect(plan.entries[0]?.blockReason).toContain('belongs to template "other"');
  });

  test("blocks a DT instance another Miravo instance applied even with --if-unmanaged=skip", async () => {
    const dt = {
      async listModels() {
        return [{ ID: "model-1", Name: "PUMP", Description: "", Version: 1 }];
      },
      async listInstances() {
        return [
          {
            ID: "inst-1",
            ModelID: "model-1",
            Name: "pump-001",
            Topic: "digitaltwins.PUMP.pump-001",
            Interval: 1,
            FlatHierarchy: null,
            Version: 1,
          },
        ];
      },
      async listStaticAttributes() {
        return [{ Key: "miravo", Value: "instance-b:smart-factory:pump-001" }];
      },
      async listParameters() {
        return [];
      },
    } as unknown as LEDigitalTwins;
    const desired: ApplyDesiredState = {
      devices: [],
      models: [],
      assets: [
        {
          assetId: "pump-001",
          modelName: "pump",
          dtInstanceName: "pump-001",
          dtModelName: "PUMP",
          boundDeviceName: "pump-001",
          browsePath: "area/line/pump-001",
          areaName: "area",
          lineName: "line",
        },
      ],
    };
    const { plan } = await buildApplyPlan(
      createHubMock([]),
      dt,
      desired,
      createApplyOptions(["assets"]),
    );
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ action: "blocked", resourceType: "asset" });
    expect(plan.entries[0]?.blockReason).toContain(
      'belongs to template "smart-factory" of another Miravo instance (id instance-b)',
    );
  });
});
