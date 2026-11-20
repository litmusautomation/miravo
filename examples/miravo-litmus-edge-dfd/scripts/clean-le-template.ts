/**
 * Turns a template downloaded from the source Edge, a Litmus Edge with the plant applied (System > Device
 * Management > Template) into the le-setup/le-template.json that `docker
 * compose up` imports.
 *
 * That Edge reaches Miravo and PostgreSQL through the Docker host; in the
 * compose stack each device dials its controller's plant name (the `miravo`
 * service's aliases, `{asset}.det.acme.internal`, MQTT through
 * `mqtt.det.acme.internal`) and connectors reach `postgresql`. Analytics
 * state variables are reset so a fresh Edge starts with empty windows, and
 * devices are stored stopped: le-setup starts them after the import, once the
 * twins exist, so every twin receives each tag's first value. OPC UA session
 * certificates and keys are dropped: each Edge generates its own. Analytics
 * processors that sit in no workspace (left behind by earlier edits) are
 * dropped too.
 *
 * Usage: bun scripts/clean-le-template.ts <downloaded.json> [le-setup/le-template.json]
 */

interface Template {
  devicehub?: {
    Devs?: {
      Dev: {
        name: string;
        driverId: string;
        stopped: boolean;
        meta_tags?: string | Record<string, unknown>;
        settings?: Record<string, unknown>;
      };
    }[];
  };
  analytics2?: {
    Processors?: { ID: string; InputEvents?: string[] | null; InputWaits?: string[] | null }[];
    Positions?: { ID: string }[];
    Variables?: { Name?: string; DBValue?: string; Value?: string }[];
  };
}

const BUILD_HOST = "host.docker.internal";
const SITE_HOST = "{asset}.det.acme.internal";
const MQTT_CLIENT_DRIVER = "236e3a53-e133-48d6-96f4-d95e61c7592a";

const [source, target = "le-setup/le-template.json"] = Bun.argv.slice(2);
if (!source) {
  console.error(
    "Missing the downloaded template. Run: bun scripts/clean-le-template.ts <downloaded.json>",
  );
  process.exit(1);
}

let text = await Bun.file(source).text();
text = text.replaceAll(`\\"hostname\\":\\"${BUILD_HOST}\\"`, `\\"hostname\\":\\"postgresql\\"`);

const template = JSON.parse(text) as Template;
for (const device of template.devicehub?.Devs ?? []) {
  const meta = device.Dev.meta_tags;
  const marker = (typeof meta === "string" ? JSON.parse(meta) : meta)?.["miravo"];
  const assetId = String(marker ?? "").split(":")[2] ?? "";
  const mqtt = device.Dev.driverId.toLowerCase() === MQTT_CLIENT_DRIVER;
  if (!assetId && !mqtt) {
    console.error(
      `Device "${device.Dev.name}" has no miravo marker. Delete it on the source Edge or re-apply it with miravo le apply.`,
    );
    process.exit(1);
  }
  const host = SITE_HOST.replaceAll("{asset}", mqtt ? "mqtt" : assetId);
  const settings = device.Dev.settings ?? {};
  for (const [key, value] of Object.entries(settings))
    if (typeof value === "string") settings[key] = value.replaceAll(BUILD_HOST, host);
  device.Dev.stopped = true;
  delete settings["SessionCertificate"];
  delete settings["SessionPrivateKey"];
}
const placed = new Set((template.analytics2?.Positions ?? []).map((position) => position.ID));
const processors = template.analytics2?.Processors ?? [];
const orphans = processors.filter((processor) => !placed.has(processor.ID)).length;
if (template.analytics2 && orphans > 0)
  template.analytics2.Processors = processors.filter((processor) => placed.has(processor.ID));
const kept = new Set(template.analytics2?.Processors?.map((processor) => processor.ID));
const dangling = (template.analytics2?.Processors ?? []).flatMap((processor) =>
  [...(processor.InputEvents ?? []), ...(processor.InputWaits ?? [])].filter((id) => !kept.has(id)),
);
if (dangling.length > 0) {
  console.error(
    `Processors outside every workspace still feed ${dangling.length} input(s): ${[...new Set(dangling)].join(", ")}. Add them to a workspace on the source Edge and export again.`,
  );
  process.exit(1);
}
for (const variable of template.analytics2?.Variables ?? []) {
  if ("DBValue" in variable) variable.DBValue = "{}";
  if ("Value" in variable) variable.Value = "{}";
}

await Bun.write(target, `${JSON.stringify(template, null, 2)}\n`);
console.log(
  `Wrote ${target}: ${template.devicehub?.Devs?.length ?? 0} devices, ${template.analytics2?.Processors?.length ?? 0} analytics processors (${orphans} orphans dropped), ${template.analytics2?.Variables?.length ?? 0} variables reset.`,
);

export {};
