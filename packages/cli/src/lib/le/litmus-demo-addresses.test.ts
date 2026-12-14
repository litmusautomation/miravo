import { afterAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { parse as parseYAML } from "yaml";
import { LE_DRIVER_IDS } from "./le-drivers.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

/**
 * `le-template.json` in the Litmus Edge demo hard-codes every Modbus register and S7 DB address,
 * while the adapters assign them at runtime. When a model gains or reorders a member the committed
 * addresses silently drift and LE reads the wrong registers. This pins the file to the addresses
 * and controller hosts `miravo le apply` would create today.
 */

type AddressedProtocol = "modbus" | "s7";

const DEMO_DIR = resolve(import.meta.dir, "../../../../../examples/miravo-litmus-edge-dfd");
const LE_TEMPLATE_PATH = join(DEMO_DIR, "le-setup/le-template.json");
const TEMPLATE_ID = "acme-detroit";

/** LE 4.3 exports store some objects as JSON strings, older ones as objects. */
type JsonObject = Record<string, unknown>;

interface CommittedDevice {
  readonly Dev: {
    readonly id: string;
    readonly driverId: string;
    readonly meta_tags: string | JsonObject;
    readonly settings: string | JsonObject;
  };
  readonly Registers: readonly {
    readonly name: string;
    readonly id: string;
    readonly deviceId: string;
    readonly tag_name: string;
    readonly value_type: string;
    readonly settings: string | JsonObject;
  }[];
}

/** Modbus tags differ only by address; S7 tags also by register kind, DB and value type. */
function addressKey(
  protocol: AddressedProtocol,
  name: string,
  valueType: string,
  settings: ReadonlyMap<string, string>,
): string {
  const address = String(settings.get("address"));
  return protocol === "modbus"
    ? `${name} @${address} ${valueType}`
    : `${name} DB${settings.get("DB")} @${address} ${valueType}`;
}

function asObject(value: string | JsonObject): JsonObject {
  return typeof value === "string" ? (JSON.parse(value) as JsonObject) : value;
}

interface Binding {
  id: string;
  name: string;
  schemaId: string;
  topicExpression: string;
  unit: string;
  dataType: string;
  skipParentKey: boolean;
}

interface Twin {
  id: string;
  name: string;
  dynamicAttributes: Binding[];
  transformationBackup: { ID: string; Name: string; Schema: string; SchemaType: string }[];
}

interface TwinModel extends Twin {
  hierarchyNodes: {
    id: string;
    name: string;
    attributeId: string;
    attributeType: string;
    parentId: string;
    isFolder: boolean;
    position: number;
  }[];
}

interface TwinInstance extends Twin {
  modelId: string;
  parameters: { name: string; value: string }[];
}

function checkBindings(owner: Twin, planned: TwinModel, model?: TwinModel) {
  const modelId = model ? "00000000-0000-0000-0000-000000000000" : owner.id;
  const instanceId = model ? owner.id : "00000000-0000-0000-0000-000000000000";
  expect(owner.dynamicAttributes).toHaveLength(planned.dynamicAttributes.length);
  expect(owner.transformationBackup).toHaveLength(planned.dynamicAttributes.length);
  for (const {
    name,
    topicExpression,
    unit,
    dataType,
    skipParentKey,
  } of planned.dynamicAttributes) {
    const attr = owner.dynamicAttributes.find((a) => a.name === name);
    expect(attr).toMatchObject({
      name,
      topicExpression,
      unit,
      dataType,
      skipParentKey,
      modelId,
      instanceId,
      parentId: model?.dynamicAttributes.find((a) => a.name === name)?.id ?? instanceId,
    });
    expect(owner.transformationBackup.find((t) => t.ID === attr?.schemaId)).toMatchObject({
      Name: name,
      Schema: JSON.stringify({ [name]: "$.value" }),
      SchemaType: "json",
      InstanceID: instanceId,
      ModelID: modelId,
    });
  }
}

const scratchRoot = await mkdtemp(join(tmpdir(), "miravo-litmus-demo-"));
afterAll(() => rm(scratchRoot, { recursive: true, force: true }));

async function planSite(site: string, sourceHostname: string, protocol?: AddressedProtocol) {
  const bundleDir = join(scratchRoot, site);
  await cp(join(DEMO_DIR, "miravo", site), bundleDir, { recursive: true });
  const templatePath = join(bundleDir, `${site}.miravo.yaml`);

  const { desired } = await buildDesiredStateFromTemplate({
    templatePath,
    templateId: site,
    catalog: new ContentCatalog({ cwd: scratchRoot, miravoHome: join(scratchRoot, ".home") }),
    sourceHostname,
    protocol,
  });
  return desired;
}

async function committedDevices(): Promise<readonly CommittedDevice[]> {
  const template = (await Bun.file(LE_TEMPLATE_PATH).json()) as {
    devicehub: { Devs: readonly CommittedDevice[] };
  };
  return template.devicehub.Devs;
}

function markerOf(device: CommittedDevice): {
  templateId: string | undefined;
  assetId: string | undefined;
} {
  const [, templateId, assetId] = String(asObject(device.Dev.meta_tags)["miravo"] ?? "").split(":");
  return { templateId, assetId };
}

async function plannedAddresses(
  site: string,
  protocol: AddressedProtocol,
): Promise<Map<string, string>> {
  const desired = await planSite(site, "localhost", protocol);

  const addresses = new Map<string, string>();
  for (const device of desired.devices) {
    for (const tag of device.tags) {
      const settings = new Map(tag.properties.map(({ Key, Value }) => [Key, Value]));
      addresses.set(
        `${device.assetId}/${tag.tagName}`,
        addressKey(protocol, tag.name, tag.valueType, settings),
      );
    }
  }
  return addresses;
}

async function committedAddresses(
  site: string,
  protocol: AddressedProtocol,
): Promise<Map<string, string>> {
  const addresses = new Map<string, string>();
  const occupied = new Set<string>();
  const widths = new Map(
    Object.entries(
      protocol === "modbus"
        ? { word: 1, float32: 2, uint32: 2 }
        : { bool: 1, uint: 2, udint: 4, lreal: 8, string: 256 },
    ),
  );
  for (const device of await committedDevices()) {
    const { Dev, Registers } = device;
    const { templateId, assetId } = markerOf(device);
    // Exports lowercase driver ids
    const matches = Dev.driverId.toUpperCase() === LE_DRIVER_IDS[protocol].toUpperCase();
    if (!matches || templateId !== site) continue;
    for (const register of Registers) {
      const settings = new Map(
        Object.entries(asObject(register.settings)).map(([key, value]) => [key, String(value)]),
      );
      const key = `${assetId}/${register.tag_name}`;
      expect(addresses.has(key)).toBe(false);
      const width = widths.get(register.value_type);
      if (!width) throw new Error(`Check the ${protocol} width of ${key}: ${register.value_type}`);
      const db = protocol === "s7" ? Number(settings.get("DB")) : 1;
      expect(Number.isInteger(db) && db >= 1 && db <= 65535).toBe(true);
      const offset = Number(settings.get("address")) / (register.name === "DB(bit)" ? 10 : 1);
      expect(Number.isInteger(offset) && offset >= 0 && offset + width <= 65536).toBe(true);
      for (let i = offset; i < offset + width; i++) {
        const slot = `${db}:${i}`;
        expect(occupied.has(slot), `${key} overlaps ${slot}`).toBe(false);
        occupied.add(slot);
      }
      addresses.set(key, addressKey(protocol, register.name, register.value_type, settings));
    }
  }
  return addresses;
}

describe("Litmus demo le-template.json addresses", () => {
  test.each([
    ["modbus", ["acme-detroit-compressor-001", "acme-detroit-genset-001", "acme-detroit-vfd-001"]],
    ["s7", ["acme-detroit-chiller-001", "acme-detroit-press-op40"]],
  ] as const)(
    "committed %s registers match the planner's address map",
    async (protocol, devices) => {
      const planned = await plannedAddresses(TEMPLATE_ID, protocol);
      const committed = await committedAddresses(TEMPLATE_ID, protocol);

      const assets = new Set([...planned.keys()].map((key) => key.split("/")[0]));
      expect([...assets].sort()).toEqual([...devices]);
      // Refresh with bun examples/miravo-litmus-edge-dfd/scripts/refresh-registers.ts.
      expect(Object.fromEntries([...committed].sort())).toEqual(
        Object.fromEntries([...planned].sort()),
      );
    },
  );

  test("fresh projects migrate press state from DB2 byte 1928 to 4040 without replacing its register", async () => {
    const template = (await Bun.file(LE_TEMPLATE_PATH).json()) as {
      devicehub: { Devs: CommittedDevice[] };
    };
    const legacy = structuredClone(template);
    const press = legacy.devicehub.Devs.find(
      (d) => markerOf(d).assetId === "acme-detroit-press-op40",
    );
    const state = press?.Registers.find((r) => r.tag_name === "state");
    if (!state) throw new Error("Missing press state");
    expect(asObject(state.settings)).toMatchObject({ DB: "2", address: "4040" });
    const file = join(scratchRoot, "legacy.json");
    Object.assign(state, { settings: { ...asObject(state.settings), address: "1928" } });
    await Bun.write(file, JSON.stringify(legacy));
    await Bun.$`bun ${join(DEMO_DIR, "scripts/refresh-registers.ts")} ${file}`.quiet();
    expect(await Bun.file(file).json()).toEqual(template);
  });

  test("twin folders, transformations and instance bindings follow the plant plan", async () => {
    const desired = await planSite(TEMPLATE_ID, "localhost");
    const { dtwin } = (await Bun.file(LE_TEMPLATE_PATH).json()) as {
      dtwin: { models: TwinModel[]; instances: TwinInstance[] };
    };
    expect(dtwin.models).toHaveLength(desired.models.length);
    expect(dtwin.instances).toHaveLength(desired.assets.length);
    for (const plan of desired.models) {
      const [planned] = plan.leDtJson as [TwinModel];
      const assets = desired.assets.filter((a) => a.dtModelName === plan.name);
      const names = planned.dynamicAttributes.map((a) => a.name).sort();
      expect(planned.transformationBackup.map((t) => t.Name).sort()).toEqual(names);
      expect(
        planned.hierarchyNodes
          .filter((n) => n.attributeType === "dynamic")
          .map((n) => n.name)
          .sort(),
      ).toEqual(names);
      const model = dtwin.models.find((m) => m.name === plan.name);
      if (!model) throw new Error(`Missing twin model ${plan.name}`);
      checkBindings(model, planned);
      expect(model.hierarchyNodes).toHaveLength(planned.hierarchyNodes.length);
      for (const node of planned.hierarchyNodes.filter((n) => n.attributeType === "dynamic")) {
        const folder = planned.hierarchyNodes.find((n) => n.id === node.parentId);
        const parent = model.hierarchyNodes.find((n) => n.isFolder && n.name === folder?.name);
        expect(parent).toBeDefined();
        const attr = model.dynamicAttributes.find((a) => a.name === node.name);
        expect(model.hierarchyNodes.find((n) => n.attributeId === attr?.id)).toMatchObject({
          name: node.name,
          modelId: model.id,
          parentId: parent?.id,
          position: node.position,
          attributeType: "dynamic",
        });
      }
      for (const asset of assets) {
        const instance = dtwin.instances.find((i) => i.name === asset.dtInstanceName);
        if (!instance) throw new Error(`Missing twin instance ${asset.dtInstanceName}`);
        expect(instance.modelId).toBe(model.id);
        expect(instance.parameters.find((p) => p.name === "device")?.value).toBe(
          asset.boundDeviceName,
        );
        checkBindings(instance, planned, model);
      }
    }
  });

  test("offline refresh accepts mixed DeviceHub metadata encodings and retains IDs", async () => {
    const template = (await Bun.file(LE_TEMPLATE_PATH).json()) as {
      devicehub: {
        Devs: { Dev: { meta_tags: JsonObject | string }; Registers: { name: string }[] }[];
      };
      dtwin: { models: TwinModel[]; instances: TwinInstance[] };
    };
    const device = template.devicehub.Devs[0]?.Dev;
    if (!device) throw new Error("Missing demo device");
    device.meta_tags = JSON.stringify(asObject(device.meta_tags));
    const file = join(scratchRoot, "mixed.json");
    const stale = structuredClone(template);
    const first = stale.devicehub.Devs[0]?.Registers[0];
    if (!first) throw new Error("Missing register");
    first.name = "stale";
    for (const twin of [...stale.dtwin.models, ...stale.dtwin.instances]) {
      const binding = twin.dynamicAttributes[0];
      if (!binding) throw new Error(`Missing binding on ${twin.name}`);
      binding.topicExpression = "stale";
    }
    await Bun.write(file, JSON.stringify(stale));
    await Bun.$`bun ${join(DEMO_DIR, "scripts/refresh-registers.ts")} ${file}`.quiet();
    expect(await Bun.file(file).json()).toEqual(template);
  });

  test("every planned tag uses the plant controller or dedicated MQTT broker", async () => {
    interface PlantService {
      networks?: { plant?: { aliases?: string[] } };
    }
    const compose = parseYAML(await Bun.file(join(DEMO_DIR, "docker-compose.yml")).text()) as {
      services: Record<string, PlantService> & {
        miravo: PlantService & {
          extends: { file: string; service: string };
          environment: Record<string, string>;
        };
      };
    };
    const { extends: source, environment } = compose.services.miravo;
    const images = parseYAML(await Bun.file(join(DEMO_DIR, source.file)).text()) as {
      services: { miravo: { build: string; pull_policy: string }; "miravo-prebuilt": object };
    };
    expect(source.service).toBe(`miravo\${MIRAVO_IMAGE:+-prebuilt}`);
    expect(compose.services.miravo).not.toHaveProperty("build");
    expect(resolve(DEMO_DIR, images.services.miravo.build)).toBe(
      resolve(import.meta.dir, "../../../../.."),
    );
    expect(images.services.miravo.pull_policy).toBe("build");
    expect(images.services["miravo-prebuilt"]).not.toHaveProperty("build");
    const desired = await planSite(TEMPLATE_ID, environment["LE_SOURCE_HOSTNAME"] ?? "");
    const planned = new Map(desired.devices.map((d) => [d.assetId, d]));
    const ids = new Set<string>();

    const dialed = new Set<string>();
    for (const device of await committedDevices()) {
      const { assetId = "" } = markerOf(device);
      const settings = asObject(device.Dev.settings);
      const match = planned.get(assetId);
      if (!match) throw new Error(`Unexpected or duplicate device: ${assetId}`);
      const properties = match.properties;
      expect(device.Registers.map((r) => [r.tag_name, r.name, r.value_type]).sort()).toEqual(
        match.tags.map((t) => [t.tagName, t.name, t.valueType]).sort(),
      );
      for (const register of device.Registers) {
        expect(register.deviceId).toBe(device.Dev.id);
        expect(ids.has(register.id)).toBe(false);
        ids.add(register.id);
      }
      planned.delete(assetId);
      expect(properties.length).toBeGreaterThan(0);
      for (const { Key, Value } of properties)
        expect([assetId, Key, settings[Key]]).toEqual([assetId, Key, Value]);
      for (const { Key, Value } of properties)
        if (Key === "ServerURL") dialed.add(new URL(Value).hostname);
        else if (Key === "networkAddress" || Key === "Address") dialed.add(Value);
    }
    expect(planned.size).toBe(0);
    const broker = "mqtt.det.acme.internal";
    expect(dialed.has(broker)).toBe(true);
    for (const host of dialed) {
      const owners = Object.entries(compose.services)
        .filter(([, service]) => service.networks?.plant?.aliases?.includes(host))
        .map(([name]) => name);
      expect(owners, host).toEqual([host === broker ? "mqtt" : "miravo"]);
    }
  });
});
