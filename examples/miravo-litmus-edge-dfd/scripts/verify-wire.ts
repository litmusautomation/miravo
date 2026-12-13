import { resolve } from "node:path";
import { buildDesiredStateFromTemplate } from "../../../packages/cli/src/lib/le/le-static-planner.ts";
import { ContentCatalog } from "../../../packages/core/src/index.ts";
import { observeWire } from "../le-setup/wire.ts";
import { wireRoutes } from "../le-setup/wire-routes.ts";

const root = resolve(import.meta.dir, "..");
const site = "acme-detroit";
export const templatePath = resolve(root, `miravo/${site}/${site}.miravo.yaml`);

export async function commissioningRoutes(env: Readonly<Record<string, string | undefined>>) {
  if (!env.DETROIT_HOST)
    throw new Error(
      "Set DETROIT_HOST to the approved Miravo simulation host. No discovery is performed.",
    );
  const { desired } = await buildDesiredStateFromTemplate({
    templatePath,
    templateId: site,
    catalog: new ContentCatalog({ cwd: root, miravoHome: root }),
    sourceHostname: "{asset}.det.acme.internal",
  });
  const Devs = desired.devices.map((device) => ({
    Dev: {
      name: device.deviceName,
      settings: Object.fromEntries(device.properties.map(({ Key, Value }) => [Key, Value])),
    },
    Registers: device.tags.map((tag) => ({
      name: tag.name,
      tag_name: tag.tagName,
      value_type: tag.valueType,
      meta: { asset: device.assetId.slice(site.length + 1), unit: tag.unit, uns_path: tag.unsPath },
      settings: Object.fromEntries(tag.properties.map(({ Key, Value }) => [Key, Value])),
    })),
  }));
  return wireRoutes({ devicehub: { Devs } }, env);
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await observeWire(await commissioningRoutes(Bun.env)), null, 2));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Check the Detroit simulation and published ports.",
    );
    process.exitCode = 1;
  }
}
