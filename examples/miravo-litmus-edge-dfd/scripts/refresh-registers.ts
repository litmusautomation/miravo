/** Refresh DeviceHub registers and twin bindings in a cleaned Detroit export [path]. */
import { resolve } from "node:path";
import { buildDesiredStateFromTemplate } from "../../../packages/cli/src/lib/le/le-static-planner.ts";
import { ContentCatalog } from "../../../packages/core/src/index.ts";

interface Device {
  Dev: { id: string; meta_tags: { miravo: string } | string };
  Registers: { id: string; tag_name: string }[];
}

interface Attribute {
  id: string;
  name: string;
  schemaId: string;
  parentId: string;
  modelId: string;
  instanceId: string;
}

interface Transformation {
  ID: string;
  Name: string;
  ModelID: string;
  InstanceID: string;
}

interface Twin {
  id: string;
  name: string;
  dynamicAttributes: Attribute[];
  transformationBackup: Transformation[];
}

interface HierarchyNode {
  id: string;
  name: string;
  isFolder: boolean;
  modelId: string;
  parentId: string | null;
  attributeId: string | null;
  attributeType: string | null;
  position: number;
}

interface Model extends Twin {
  hierarchyNodes: HierarchyNode[];
}

interface Instance extends Twin {
  modelId: string;
  parameters: { name: string; value: string }[];
}

const ZERO = "00000000-0000-0000-0000-000000000000";

function reconcile<T>(
  current: T[],
  planned: T[],
  key: (item: T) => string,
  update: (item: T, old: T | undefined) => T,
): T[] {
  const previous = new Map(current.map((item) => [key(item), item]));
  const next = new Map(planned.map((item) => [key(item), item]));
  return [...new Set([...previous.keys(), ...next.keys()])].flatMap((name) => {
    const item = next.get(name);
    return item ? [update(item, previous.get(name))] : [];
  });
}

function refreshBindings(owner: Twin, plan: Model, parent?: Model) {
  const modelId = parent ? ZERO : owner.id;
  const instanceId = parent ? owner.id : ZERO;
  owner.transformationBackup = reconcile(
    owner.transformationBackup,
    plan.transformationBackup,
    (t) => t.Name,
    (t, old) => ({
      ...old,
      ...t,
      ID: old?.ID ?? Bun.randomUUIDv5(`transform:${t.Name}`, owner.id),
      ModelID: modelId,
      InstanceID: instanceId,
    }),
  );
  owner.dynamicAttributes = reconcile(
    owner.dynamicAttributes,
    plan.dynamicAttributes,
    (a) => a.name,
    (a, old) => {
      const transform = owner.transformationBackup.find((t) => t.Name === a.name);
      const parentId = parent ? parent.dynamicAttributes.find((p) => p.name === a.name)?.id : ZERO;
      if (!transform || !parentId)
        throw new Error(`Check the transformation and model for ${owner.name}.${a.name}.`);
      return {
        ...old,
        ...a,
        nestedInstanceId: null,
        nestedModelId: null,
        id: old?.id ?? Bun.randomUUIDv5(`attribute:${a.name}`, owner.id),
        modelId,
        instanceId,
        parentId,
        schemaId: transform.ID,
      };
    },
  );
}

function refreshHierarchy(model: Model, plan: Model) {
  const nodes = model.hierarchyNodes;
  const key = (n: HierarchyNode) => `${n.attributeType ?? "folder"}:${n.name}`;
  model.hierarchyNodes = reconcile(nodes, plan.hierarchyNodes, key, (node, old) => {
    if (node.attributeType !== "dynamic") {
      if (!old) throw new Error(`Re-export ${model.name} to add ${node.name}.`);
      return { ...old, position: node.position };
    }
    const folder = plan.hierarchyNodes.find((n) => n.id === node.parentId);
    const parent = nodes.find((n) => n.isFolder && n.name === folder?.name);
    const attr = model.dynamicAttributes.find((a) => a.name === node.name);
    if (!parent || !attr) throw new Error(`Check the hierarchy of ${model.name}.${node.name}.`);
    return {
      ...old,
      ...node,
      id: old?.id ?? Bun.randomUUIDv5(key(node), model.id),
      modelId: model.id,
      parentId: parent.id,
      attributeId: attr.id,
    };
  });
}

const site = "acme-detroit";
const root = resolve(import.meta.dir, "..");
const path = Bun.argv[2] ?? resolve(root, "le-setup/le-template.json");
const template = (await Bun.file(path).json()) as {
  devicehub: { Devs: Device[] };
  dtwin: { models: Model[]; instances: Instance[] };
};
const { desired } = await buildDesiredStateFromTemplate({
  templatePath: resolve(root, `miravo/${site}/${site}.miravo.yaml`),
  templateId: site,
  catalog: new ContentCatalog({ cwd: root, miravoHome: root }),
  sourceHostname: "localhost",
});
const planned = new Map(desired.devices.map((device) => [device.assetId, device]));
for (const device of template.devicehub.Devs) {
  const meta = device.Dev.meta_tags;
  const marker = (typeof meta === "string" ? JSON.parse(meta) : meta)?.miravo;
  const [, templateId, assetId = ""] = String(marker ?? "").split(":");
  const plan = planned.get(assetId);
  if (templateId !== site || !plan) throw new Error(`Re-export the changed device ${assetId}.`);
  planned.delete(assetId);
  const tags = new Map(plan.tags.map((tag) => [tag.tagName, tag]));
  const ids = new Map(device.Registers.map((r) => [r.tag_name, r.id]));
  const names = new Set([...ids.keys(), ...tags.keys()]);
  device.Registers = [...names].flatMap((name) => {
    const tag = tags.get(name);
    if (!tag) return [];
    const settings =
      plan.protocol === "mqtt"
        ? { Qos: "0", Retain: "Disable" }
        : tag.properties.length
          ? Object.fromEntries(tag.properties.map(({ Key, Value }) => [Key, Value]).sort())
          : undefined;
    return [
      {
        deviceId: device.Dev.id,
        id: ids.get(name) ?? Bun.randomUUIDv5(name, device.Dev.id),
        name: tag.name,
        tag_name: name,
        value_type: tag.valueType,
        meta: {
          access: tag.access,
          asset: assetId.slice(site.length + 1),
          eu_range_max: tag.euRange?.[1].toString(),
          eu_range_min: tag.euRange?.[0].toString(),
          model: plan.modelName,
          unit: tag.unit,
          uns_path: tag.unsPath,
        },
        settings,
      },
    ];
  });
}
if (planned.size) throw new Error(`Export new devices first: ${[...planned.keys()].join(", ")}.`);
const { models, instances } = template.dtwin;
if (models.length !== desired.models.length || instances.length !== desired.assets.length)
  throw new Error("Re-export the changed set of Detroit twins.");
for (const definition of desired.models) {
  const [plan] = definition.leDtJson as [Model];
  const model = models.find((m) => m.name === definition.name);
  if (!model) throw new Error(`Export twin model ${definition.name} first.`);
  const devices = desired.devices.filter((d) => d.modelName.toUpperCase() === definition.name);
  if (!devices.length) throw new Error(`Check Detroit device assignments for ${definition.name}.`);
  // Shared model attributes must resolve on every instance, including register-only drivers.
  const published = new Set(
    plan.dynamicAttributes
      .filter((a) => devices.every((d) => d.tags.some((tag) => tag.tagName === a.name)))
      .map((a) => a.name),
  );
  plan.dynamicAttributes = plan.dynamicAttributes.filter((a) => published.has(a.name));
  plan.transformationBackup = plan.transformationBackup.filter((t) => published.has(t.Name));
  plan.hierarchyNodes = plan.hierarchyNodes.filter(
    (node) => node.attributeType !== "dynamic" || published.has(node.name),
  );
  refreshBindings(model, plan);
  refreshHierarchy(model, plan);
  for (const asset of desired.assets.filter((a) => a.dtModelName === model.name)) {
    const instance = instances.find((i) => i.name === asset.dtInstanceName);
    const device = instance?.parameters.find((p) => p.name === "device");
    if (!instance || instance.modelId !== model.id || !device)
      throw new Error(`Re-export the twin for ${asset.assetId}.`);
    device.value = asset.boundDeviceName;
    refreshBindings(instance, plan, model);
  }
}
await Bun.write(path, `${JSON.stringify(template, null, 2)}\n`);
