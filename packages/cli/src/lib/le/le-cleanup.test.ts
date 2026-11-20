import { describe, expect, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import { buildCleanupPlan, executeCleanup } from "./le-cleanup.ts";
import type { LEDevice, LEDeviceHub } from "./le-devicehub.ts";
import type { LEDigitalTwins, LEInstance, LEModel } from "./le-digital-twins.ts";
import { STANDALONE_TEMPLATE_ID } from "./le-markers.ts";

function createModel(id: string, name: string): LEModel {
  return { ID: id, Name: name, Description: "", Version: 1 };
}

function createManagedDevice(
  name: string,
  options?: { assetId?: string; unsPath?: string },
): LEDevice {
  const assetId = options?.assetId ?? "pump-001";
  const unsPath = options?.unsPath ?? "";
  return {
    ID: `device-${name}`,
    Name: name,
    DriverID: "driver-1",
    Properties: [],
    MetaData: [
      { Name: "miravo", Value: `instance-a:smart-factory:${assetId}` },
      { Name: "uns_path", Value: unsPath },
    ],
    Description: "",
  };
}

function createInstance(id: string, name: string, modelId = "model-1"): LEInstance {
  return {
    ID: id,
    ModelID: modelId,
    Name: name,
    Topic: `digitaltwins.PUMP.${name}`,
    Interval: 1,
    FlatHierarchy: null,
    Version: 1,
  };
}

function createCleanupOptions(
  overrides?: Partial<{
    miravoId: string;
    allInstances: boolean;
    templateId: string;
    assetId: string;
    scope: readonly ("devices" | "models" | "assets")[];
    filters: { area?: string; line?: string; asset?: string };
    allManaged: boolean;
  }>,
): {
  miravoId: string;
  allInstances: boolean;
  templateId: string;
  assetId?: string;
  targetHost: string;
  scope: readonly ("devices" | "models" | "assets")[];
  filters: { area?: string; line?: string; asset?: string };
  allManaged: boolean;
  dryRun: boolean;
} {
  return {
    miravoId: overrides?.miravoId ?? "instance-a",
    allInstances: overrides?.allInstances ?? false,
    templateId: overrides?.templateId ?? "smart-factory",
    ...(overrides?.assetId !== undefined ? { assetId: overrides.assetId } : {}),
    targetHost: "le.example.local",
    scope: overrides?.scope ?? ["models"],
    filters: overrides?.filters ?? {},
    allManaged: overrides?.allManaged ?? true,
    dryRun: true,
  };
}

function managedModelStaticAttrs(): { Key: string; Value: string }[] {
  return [{ Key: "miravo", Value: "instance-a:smart-factory" }];
}

describe("buildCleanupPlan model discovery", () => {
  test("models-scope cleanup still plans deletes when DeviceHub is unavailable", async () => {
    const hub = {
      async listDevices() {
        throw new Error("LE /devicehub/v2 returned 502");
      },
    } as unknown as LEDeviceHub;
    const dt = {
      async listInstances() {
        return [];
      },
      async listModels() {
        return [createModel("model-1", "ac-induction-motor")];
      },
      async listStaticAttributes() {
        return managedModelStaticAttrs();
      },
    } as unknown as LEDigitalTwins;

    const result = await buildCleanupPlan(hub, dt, createCleanupOptions({ scope: ["models"] }));
    expect(result.plan.entries.map((e) => `${e.action}:${e.resourceType}:${e.name}`)).toEqual([
      "delete:model:ac-induction-motor",
    ]);
  });

  test("devices-scope cleanup still fails when DeviceHub is unavailable", async () => {
    const hub = {
      async listDevices() {
        throw new Error("LE /devicehub/v2 returned 502");
      },
    } as unknown as LEDeviceHub;
    const dt = {} as unknown as LEDigitalTwins;

    await expect(
      buildCleanupPlan(hub, dt, createCleanupOptions({ scope: ["devices"] })),
    ).rejects.toThrow("502");
  });

  test("applies area and line filters before deleting devices or assets", async () => {
    const devices = [
      createManagedDevice("pump-001", {
        assetId: "pump-001",
        unsPath: "area_a/line_a/pump-001",
      }),
      createManagedDevice("pump-002", {
        assetId: "pump-002",
        unsPath: "area_b/line_b/pump-002",
      }),
    ];
    const assets = [createInstance("inst-1", "pump-001"), createInstance("inst-2", "pump-002")];

    const hub: LEDeviceHub = {
      async listDevices() {
        return devices;
      },
    } as unknown as LEDeviceHub;

    const dt: LEDigitalTwins = {
      async listModels() {
        return [];
      },
      async listInstances() {
        return assets;
      },
      async listStaticAttributes(opts: { modelId?: string; instanceId?: string }) {
        if (opts.instanceId === "inst-1") {
          return [
            { Key: "miravo", Value: "instance-a:smart-factory:pump-001" },
            { Key: "uns_path", Value: "area_a/line_a/pump-001" },
          ];
        }
        if (opts.instanceId === "inst-2") {
          return [
            { Key: "miravo", Value: "instance-a:smart-factory:pump-002" },
            { Key: "uns_path", Value: "area_b/line_b/pump-002" },
          ];
        }
        return [];
      },
    } as unknown as LEDigitalTwins;

    const result = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        allManaged: false,
        scope: ["devices", "assets"],
        filters: { area: "area_a", line: "line_a" },
      }),
    );

    expect(result.plan.entries.map((entry) => `${entry.resourceType}:${entry.name}`)).toEqual([
      "asset:pump-001",
      "device:pump-001",
    ]);
  });

  test("matches area and line filters against the tail of namespaced UNS paths", async () => {
    const devices = [
      createManagedDevice("pump-001", {
        assetId: "pump-001",
        unsPath: "enterprise/site/area_a/line_a/pump-001",
      }),
      createManagedDevice("pump-002", {
        assetId: "pump-002",
        unsPath: "enterprise/site/area_b/line_b/pump-002",
      }),
    ];
    const assets = [createInstance("inst-1", "pump-001"), createInstance("inst-2", "pump-002")];

    const hub: LEDeviceHub = {
      async listDevices() {
        return devices;
      },
    } as unknown as LEDeviceHub;

    const dt: LEDigitalTwins = {
      async listModels() {
        return [];
      },
      async listInstances() {
        return assets;
      },
      async listStaticAttributes(opts: { modelId?: string; instanceId?: string }) {
        if (opts.instanceId === "inst-1") {
          return [
            { Key: "miravo", Value: "instance-a:smart-factory:pump-001" },
            { Key: "uns_path", Value: "enterprise/site/area_a/line_a/pump-001" },
          ];
        }
        if (opts.instanceId === "inst-2") {
          return [
            { Key: "miravo", Value: "instance-a:smart-factory:pump-002" },
            { Key: "uns_path", Value: "enterprise/site/area_b/line_b/pump-002" },
          ];
        }
        return [];
      },
    } as unknown as LEDigitalTwins;

    const result = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        allManaged: false,
        scope: ["devices", "assets"],
        filters: { area: "area_a", line: "line_a" },
      }),
    );

    expect(result.plan.entries.map((entry) => `${entry.resourceType}:${entry.name}`)).toEqual([
      "asset:pump-001",
      "device:pump-001",
    ]);
  });

  test("throws when ListInstances fails during cleanup discovery", async () => {
    const hub: LEDeviceHub = {
      async listDevices() {
        return [];
      },
    } as unknown as LEDeviceHub;

    const dt: LEDigitalTwins = {
      async listModels() {
        return [];
      },
      async listInstances() {
        throw new Error("LE offline");
      },
    } as unknown as LEDigitalTwins;

    await expect(
      buildCleanupPlan(hub, dt, createCleanupOptions({ scope: ["assets"] })),
    ).rejects.toThrow(MiravoError);
  });

  test("all-managed includes models with DT markers when devices are gone", async () => {
    const models = [
      createModel("model-1", "AC-INDUCTION-MOTOR"),
      createModel("model-2", "AC-INDUCTION-MOTOR"),
      createModel("model-3", "UNRELATED-MODEL"),
    ];

    const hub: LEDeviceHub = {
      async listDevices() {
        return [];
      },
    } as unknown as LEDeviceHub;

    const dt: LEDigitalTwins = {
      async listInstances() {
        return [];
      },
      async listModels() {
        return models;
      },
      async listStaticAttributes(opts: { modelId?: string; instanceId?: string }) {
        const mid = opts.modelId;
        if (mid === "model-1" || mid === "model-2") return managedModelStaticAttrs();
        return [];
      },
    } as unknown as LEDigitalTwins;

    const result = await buildCleanupPlan(hub, dt, createCleanupOptions({ allManaged: true }));

    expect(result.plan.entries).toHaveLength(2);
    expect(result.plan.entries.map((entry) => entry.resourceId).sort()).toEqual([
      "model-1",
      "model-2",
    ]);
  });
});

describe("executeCleanup duplicate-safe deletion", () => {
  test("deletes duplicate model names by resource ID", async () => {
    const models = [
      createModel("model-1", "AC-INDUCTION-MOTOR"),
      createModel("model-2", "AC-INDUCTION-MOTOR"),
    ];

    const hub: LEDeviceHub = {
      async listDevices() {
        return [];
      },
    } as unknown as LEDeviceHub;

    const deletedModelIds: string[] = [];
    const dt: LEDigitalTwins = {
      async listInstances() {
        return [];
      },
      async listModels() {
        return models;
      },
      async listStaticAttributes(opts: { modelId?: string; instanceId?: string }) {
        const mid = opts.modelId;
        if (mid === "model-1" || mid === "model-2") return managedModelStaticAttrs();
        return [];
      },
      async deleteModel(id: string) {
        deletedModelIds.push(id);
      },
    } as unknown as LEDigitalTwins;

    const planResult = await buildCleanupPlan(hub, dt, createCleanupOptions({ allManaged: true }));
    const result = await executeCleanup(
      hub,
      dt,
      planResult,
      createCleanupOptions({ allManaged: true }),
    );

    expect(result.failed).toBe(0);
    expect(result.deleted).toBe(2);
    expect(deletedModelIds.sort()).toEqual(["model-1", "model-2"]);
  });
});

describe("buildCleanupPlan models still used by instances", () => {
  const hub = {
    async listDevices() {
      return [];
    },
  } as unknown as LEDeviceHub;

  function dtWithInstances(
    instances: readonly LEInstance[],
    deletedModels: string[] = [],
  ): LEDigitalTwins {
    return {
      async listModels() {
        return [createModel("model-1", "ac-induction-motor")];
      },
      async listInstances() {
        return instances;
      },
      async listStaticAttributes(opts: { modelId?: string }) {
        return opts.modelId ? managedModelStaticAttrs() : [];
      },
      async deleteModel(id: string) {
        deletedModels.push(id);
      },
    } as unknown as LEDigitalTwins;
  }

  test("models-only plan blocks a model that instances still use, with the fix", async () => {
    const dt = dtWithInstances([
      createInstance("i-1", "motor-001"),
      createInstance("i-2", "motor-002"),
    ]);

    const { plan } = await buildCleanupPlan(hub, dt, createCleanupOptions({ scope: ["models"] }));

    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ action: "blocked", resourceType: "model" });
    expect(plan.entries[0]?.blockReason).toContain(
      "still used by 2 DT instance(s) (motor-001, motor-002)",
    );
    expect(plan.entries[0]?.blockReason).toContain("Fix: remove the instances first");
  });

  test("models-only plan still deletes a model with no instances", async () => {
    const { plan } = await buildCleanupPlan(
      hub,
      dtWithInstances([createInstance("i-1", "pump-001", "other-model")]),
      createCleanupOptions({ scope: ["models"] }),
    );

    expect(plan.entries.map((e) => `${e.action}:${e.name}`)).toEqual(["delete:ac-induction-motor"]);
  });

  test("models-only plan still deletes models when the instance list is unavailable", async () => {
    const dt = {
      ...dtWithInstances([]),
      async listInstances() {
        throw new Error("LE /digital-twins/v2 returned 502");
      },
    } as unknown as LEDigitalTwins;

    const { plan } = await buildCleanupPlan(hub, dt, createCleanupOptions({ scope: ["models"] }));

    expect(plan.entries.map((e) => e.action)).toEqual(["delete"]);
  });

  test("default scope deletes the instances first so the model is not blocked", async () => {
    const dt = dtWithInstances([createInstance("i-1", "motor-001")]);

    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({ scope: ["assets", "models"] }),
    );

    expect(plan.entries.map((e) => `${e.action}:${e.resourceType}`)).toEqual([
      "delete:asset",
      "delete:model",
    ]);
  });

  test("executing a blocked model reports a failure without calling DeleteModel", async () => {
    const deletedModels: string[] = [];
    const dt = dtWithInstances([createInstance("i-1", "motor-001")], deletedModels);
    const opts = createCleanupOptions({ scope: ["models"] });

    const result = await executeCleanup(hub, dt, await buildCleanupPlan(hub, dt, opts), opts);

    expect(deletedModels).toEqual([]);
    expect(result.deleted).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.error).toContain("still used by 1 DT instance(s)");
  });
});

interface OwnedFixture {
  readonly instance: string;
  readonly template: string;
  readonly asset: string;
  readonly model: string;
}

function ownedDevice(owner: OwnedFixture): LEDevice {
  return {
    ...createManagedDevice(owner.asset, { assetId: owner.asset }),
    ID: `device-${owner.instance}-${owner.asset}`,
    MetaData: [
      { Name: "miravo", Value: `${owner.instance}:${owner.template}:${owner.asset}` },
      { Name: "uns_path", Value: `area/line/${owner.asset}` },
    ],
  };
}

function ownedInstance(owner: OwnedFixture): LEInstance {
  return createInstance(
    `inst-${owner.instance}-${owner.asset}`,
    owner.asset,
    `model-${owner.model.toUpperCase()}`,
  );
}

interface ModelFixture {
  readonly name: string;
  readonly instance: string;
  readonly template: string;
}

function scopedTarget(
  owners: readonly OwnedFixture[],
  models: readonly ModelFixture[] = [],
): {
  hub: LEDeviceHub;
  dt: LEDigitalTwins;
} {
  const hub = {
    async listDevices() {
      return owners.map(ownedDevice);
    },
  } as unknown as LEDeviceHub;
  const dt = {
    async listModels() {
      return models.map((m) => createModel(`model-${m.name}`, m.name));
    },
    async listInstances() {
      return owners.map(ownedInstance);
    },
    async listStaticAttributes(opts: { instanceId?: string; modelId?: string }) {
      const model = models.find((m) => `model-${m.name}` === opts.modelId);
      if (model) {
        return [{ Key: "miravo", Value: `${model.instance}:${model.template}` }];
      }
      const owner = owners.find((o) => `inst-${o.instance}-${o.asset}` === opts.instanceId);
      if (!owner) return [];
      return [{ Key: "miravo", Value: `${owner.instance}:${owner.template}:${owner.asset}` }];
    },
  } as unknown as LEDigitalTwins;
  return { hub, dt };
}

function plannedNames(plan: {
  entries: readonly { resourceType: string; name: string }[];
}): string[] {
  return plan.entries.map((e) => `${e.resourceType}:${e.name}`).sort();
}

describe("buildCleanupPlan ownership scoping", () => {
  const owners: OwnedFixture[] = [
    { instance: "instance-a", template: "line-one", asset: "pump-001", model: "pump" },
    { instance: "instance-a", template: "line-two", asset: "fan-001", model: "fan" },
    {
      instance: "instance-a",
      template: STANDALONE_TEMPLATE_ID,
      asset: "motor-001",
      model: "motor",
    },
    { instance: "instance-b", template: "line-one", asset: "pump-002", model: "pump" },
  ];

  test("template cleanup deletes only that template's resources of this instance", async () => {
    const { hub, dt } = scopedTarget(owners);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        templateId: "line-one",
        allManaged: false,
        scope: ["devices", "assets"],
      }),
    );
    expect(plannedNames(plan)).toEqual(["asset:pump-001", "device:pump-001"]);
  });

  test("standalone asset cleanup deletes only that asset and spares template assets", async () => {
    const { hub, dt } = scopedTarget(owners);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        templateId: STANDALONE_TEMPLATE_ID,
        assetId: "motor-001",
        allManaged: false,
        scope: ["devices", "assets"],
      }),
    );
    expect(plannedNames(plan)).toEqual(["asset:motor-001", "device:motor-001"]);
  });

  test("asset cleanup spares a template asset that shares the asset id", async () => {
    const { hub, dt } = scopedTarget(owners);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        templateId: STANDALONE_TEMPLATE_ID,
        assetId: "pump-001",
        allManaged: false,
        scope: ["devices", "assets"],
      }),
    );
    expect(plan.entries).toEqual([]);
  });

  test("two instances sharing a template id never touch each other's resources", async () => {
    const { hub, dt } = scopedTarget(owners);
    const instanceB = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        miravoId: "instance-b",
        templateId: "line-one",
        allManaged: false,
        scope: ["devices", "assets"],
      }),
    );
    expect(plannedNames(instanceB.plan)).toEqual(["asset:pump-002", "device:pump-002"]);

    const instanceC = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        miravoId: "instance-c",
        templateId: "line-one",
        allManaged: false,
        scope: ["devices", "assets"],
      }),
    );
    expect(instanceC.plan.entries).toEqual([]);
  });

  test("an all-instances cleanup takes the template from every instance, and nothing else", async () => {
    const { hub, dt } = scopedTarget(owners);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        allInstances: true,
        templateId: "line-one",
        allManaged: false,
        scope: ["devices", "assets"],
      }),
    );
    expect(plannedNames(plan)).toEqual([
      "asset:pump-001",
      "asset:pump-002",
      "device:pump-001",
      "device:pump-002",
    ]);
  });

  test("a marker without an instance id is not Miravo's, even for an all-instances cleanup", async () => {
    const { hub, dt } = scopedTarget([
      { instance: "", template: "line-one", asset: "pump-003", model: "pump" },
    ]);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        allInstances: true,
        templateId: "line-one",
        allManaged: false,
        scope: ["devices", "assets"],
      }),
    );
    expect(plan.entries).toEqual([]);
  });
});

describe("buildCleanupPlan model scoping", () => {
  const models: ModelFixture[] = [
    { name: "LINE_ONE_MODEL", instance: "instance-a", template: "line-one" },
    { name: "LINE_TWO_MODEL", instance: "instance-a", template: "line-two" },
    { name: "SOLO_MODEL", instance: "instance-a", template: STANDALONE_TEMPLATE_ID },
    { name: "OTHER_INSTANCE_MODEL", instance: "instance-b", template: "line-one" },
  ];

  test("template cleanup plans only the models marked for that template and instance", async () => {
    const { hub, dt } = scopedTarget([], models);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({ templateId: "line-one", allManaged: false, scope: ["models"] }),
    );
    expect(plannedNames(plan)).toEqual(["model:LINE_ONE_MODEL"]);
  });

  test("an all-instances template cleanup also plans the template's models of other instances", async () => {
    const { hub, dt } = scopedTarget([], models);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        allInstances: true,
        templateId: "line-one",
        allManaged: false,
        scope: ["models"],
      }),
    );
    expect(plannedNames(plan)).toEqual(["model:LINE_ONE_MODEL", "model:OTHER_INSTANCE_MODEL"]);
  });

  test("a device never pulls in a same-named model marked for another template", async () => {
    const owners: OwnedFixture[] = [
      { instance: "instance-a", template: "line-one", asset: "pump-001", model: "line_two_model" },
    ];
    const { hub, dt } = scopedTarget(owners, models);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        allInstances: true,
        templateId: "line-one",
        allManaged: false,
        scope: ["devices", "models", "assets"],
      }),
    );
    expect(plannedNames(plan)).toEqual([
      "asset:pump-001",
      "device:pump-001",
      "model:LINE_ONE_MODEL",
      "model:OTHER_INSTANCE_MODEL",
    ]);
  });

  test("a template named like the standalone marker still cannot take standalone models", async () => {
    const { hub, dt } = scopedTarget([], models);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({ templateId: "standalone", allManaged: false, scope: ["models"] }),
    );
    expect(plan.entries).toEqual([]);
  });

  test("asset cleanup never plans a model through its own marker", async () => {
    const { hub, dt } = scopedTarget([], models);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        templateId: STANDALONE_TEMPLATE_ID,
        assetId: "motor-001",
        allManaged: false,
        scope: ["models"],
      }),
    );
    expect(plan.entries).toEqual([]);
  });

  test("asset cleanup reaches only the standalone model of its own instance", async () => {
    const owners: OwnedFixture[] = [
      {
        instance: "instance-a",
        template: STANDALONE_TEMPLATE_ID,
        asset: "solo-001",
        model: "solo_model",
      },
      { instance: "instance-a", template: "line-one", asset: "line-001", model: "line_one_model" },
    ];
    const { hub, dt } = scopedTarget(owners, models);
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        templateId: STANDALONE_TEMPLATE_ID,
        assetId: "solo-001",
        allManaged: false,
        scope: ["devices", "models", "assets"],
      }),
    );
    expect(plannedNames(plan)).toEqual(["asset:solo-001", "device:solo-001", "model:SOLO_MODEL"]);
  });
});

describe("buildCleanupPlan unknown ownership", () => {
  function failingMarkerTarget(): { hub: LEDeviceHub; dt: LEDigitalTwins } {
    const hub = {
      async listDevices() {
        return [createManagedDevice("pump-001", { assetId: "pump-001" })];
      },
    } as unknown as LEDeviceHub;
    const dt = {
      async listModels() {
        return [createModel("model-pump", "PUMP")];
      },
      async listInstances() {
        return [createInstance("inst-1", "pump-001", "model-pump")];
      },
      async listStaticAttributes() {
        throw new Error("LE returned 502");
      },
    } as unknown as LEDigitalTwins;
    return { hub, dt };
  }

  test("a failed marker read never plans the model or its instances, and blocks with a fix", async () => {
    const { hub, dt } = failingMarkerTarget();
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({
        allManaged: false,
        scope: ["devices", "models", "assets"],
      }),
    );
    const deletes = plan.entries.filter((e) => e.action === "delete");
    expect(deletes.map((e) => `${e.resourceType}:${e.name}`)).toEqual(["device:pump-001"]);
    const blocked = plan.entries.filter((e) => e.action === "blocked");
    expect(blocked.map((e) => `${e.resourceType}:${e.name}`).sort()).toEqual([
      "asset:pump-001",
      "model:PUMP",
    ]);
    expect(blocked[0]?.blockReason).toContain("retry cleanup");
  });

  test("a failed marker read is not claimed by an all-managed device fallback", async () => {
    const { hub, dt } = failingMarkerTarget();
    const { plan } = await buildCleanupPlan(
      hub,
      dt,
      createCleanupOptions({ allManaged: true, scope: ["models"] }),
    );
    expect(plan.entries.map((e) => e.action)).toEqual(["blocked"]);
  });
});
