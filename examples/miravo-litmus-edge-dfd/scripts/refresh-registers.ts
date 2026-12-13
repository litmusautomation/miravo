/** Refresh DeviceHub registers in the cleaned Detroit export without connecting to an Edge. */
import { resolve } from "node:path";
import { buildDesiredStateFromTemplate } from "../../../packages/cli/src/lib/le/le-static-planner.ts";
import { ContentCatalog } from "../../../packages/core/src/index.ts";

interface Device {
  Dev: { id: string; meta_tags: { miravo: string } };
  Registers: { id: string; tag_name: string }[];
}

const site = "acme-detroit";
const root = resolve(import.meta.dir, "..");
const path = resolve(root, "le-setup/le-template.json");
const template = (await Bun.file(path).json()) as { devicehub: { Devs: Device[] } };
const { desired } = await buildDesiredStateFromTemplate({
  templatePath: resolve(root, `miravo/${site}/${site}.miravo.yaml`),
  templateId: site,
  catalog: new ContentCatalog({ cwd: root, miravoHome: root }),
  sourceHostname: "localhost",
});
const planned = new Map(desired.devices.map((device) => [device.assetId, device]));
for (const device of template.devicehub.Devs) {
  const [, templateId, assetId = ""] = device.Dev.meta_tags.miravo.split(":");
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
await Bun.write(path, `${JSON.stringify(template, null, 2)}\n`);
