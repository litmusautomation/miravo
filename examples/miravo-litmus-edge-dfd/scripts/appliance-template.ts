import { writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { buildLeDeviceHubDeviceProperties } from "../../../packages/cli/src/lib/le/le-devicehub-properties.ts";
import { LE_DRIVER_IDS } from "../../../packages/cli/src/lib/le/le-drivers.ts";
import { buildDesiredStateFromTemplate } from "../../../packages/cli/src/lib/le/le-static-planner.ts";
import { ContentCatalog } from "../../../packages/core/src/index.ts";
import { bindDetroitIdentity, validateRuntimeId } from "../le-setup/identity.ts";
import { historyConnectors } from "./history.ts";

type Fields = Record<string, unknown>;
interface Device {
  id: string;
  name: string;
  driverId: string;
  stopped: boolean;
  meta_tags: Fields | string;
  settings: Fields | string;
}
interface Register {
  id: string;
  deviceId: string;
  tag_name: string;
  name: string;
  value_type: string;
  settings?: Fields | string;
  meta: Fields | string;
}
interface Twin {
  id: string;
  name: string;
  dynamicAttributes: { id: string; parentId: string; name: string; topicExpression: string }[];
}
interface TwinInstance extends Twin {
  modelId: string;
  parameters: { name: string; value: string }[];
}
interface Template {
  version: string;
  dtwin: { models: Twin[]; instances: TwinInstance[] };
  analytics2: {
    Variables: { DBValue?: string; Value?: string }[];
    Processors: {
      FunctionName: string;
      IsActive: boolean;
      Config: { settings: { topic?: string } };
    }[];
  };
  stats: { devices: { id: string; name: string }[] };
  devicehub: { Devs: { Dev: Device; Registers: Register[] }[] };
  cc: { instances: { providerId: string; config: Fields | string }[] };
}

const root = join(import.meta.dir, "..");
const site = "acme-detroit";
export const exportPath = join(root, "le-setup/le-template.json");
export const templatePath = join(root, `miravo/${site}/${site}.miravo.yaml`);
const { desired } = await buildDesiredStateFromTemplate({
  templatePath,
  templateId: site,
  catalog: new ContentCatalog({ cwd: root, miravoHome: root }),
  sourceHostname: "{asset}.det.acme.internal",
});
const controllers = new Map(desired.devices.map((d) => [d.assetId.slice(site.length + 1), d]));

function routes(env: Readonly<Record<string, string | undefined>>) {
  const host = env["DETROIT_HOST"] ?? "";
  const first = Number(host.split(".")[0]);
  if (!isIPv4(host) || first === 0 || first === 127 || first >= 224) {
    throw new Error("Set DETROIT_HOST to the lab host's non-loopback IPv4 address.");
  }
  const used = new Set<number>();
  function port(protocol: string, fallback: number) {
    const key = `DETROIT_${protocol}_PORT`;
    const raw = env[key] ?? String(fallback);
    const value = Number(raw);
    if (!/^[1-9]\d{0,4}$/.test(raw) || value > 65535 || used.has(value)) {
      throw new Error(`Set ${key} to a distinct TCP port from 1 to 65535.`);
    }
    used.add(value);
    return value;
  }
  return {
    host,
    opcua: port("OPCUA", 14840),
    modbus: port("MODBUS", 1502),
    s7: port("S7", 1102),
    mqtt: port("MQTT", 11883),
    postgres: port("POSTGRES", 15432),
  };
}

function requireSource(ok: unknown): asserts ok {
  if (!ok)
    throw new Error(
      "Unsupported or unsanitized Detroit export. Restore le-setup/le-template.json before rendering.",
    );
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text, (key, value: unknown) => {
      if (/(password|private[_-]?key|sessioncertificate|secret|token)$/i.test(key))
        requireSource(value === "***");
      if (key === "SessionCertificate" || key === "SessionPrivateKey") return undefined;
      return value;
    });
  } catch {
    throw new Error("Invalid or unsanitized JSON. Restore the sanitized Detroit export.");
  }
}

function fields(raw: Fields | string): Fields {
  const value = typeof raw === "string" ? parse(raw) : raw;
  requireSource(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}

function replaceRoute(raw: Fields | string, original: Fields, replacement: Fields) {
  const value = fields(raw);
  for (const [key, expected] of Object.entries(original)) requireSource(value[key] === expected);
  Object.assign(value, replacement);
  return typeof raw === "string" ? JSON.stringify(value) : value;
}

function checkRegisters(registers: Register[], owner: string, asset: string, ids: Set<string>) {
  const device = controllers.get(asset);
  requireSource(device && Array.isArray(registers) && registers.length === device.tags.length);
  const planned = new Map(device.tags.map((tag) => [tag.tagName, tag]));
  const tags = new Set<string>();
  for (const register of registers) {
    requireSource(register?.deviceId === owner);
    const meta = fields(register.meta);
    requireSource(meta["asset"] === asset);
    const { id, tag_name: tag } = register;
    requireSource(typeof id === "string" && id.trim() && !ids.has(id));
    requireSource(typeof tag === "string" && tag.trim() && !tags.has(tag));
    const expected = planned.get(tag);
    const settings = fields(register.settings ?? {});
    if (
      !expected ||
      register.name !== expected.name ||
      register.value_type !== expected.valueType ||
      meta["uns_path"] !== expected.unsPath ||
      meta["unit"] !== expected.unit ||
      expected.properties.some(({ Key, Value }) => settings[Key] !== Value)
    )
      throw new Error(
        `Detroit register plan mismatch for ${asset}.${tag}. Restore the sanitized export or refresh its registers.`,
      );
    ids.add(id);
    tags.add(tag);
  }
  return tags;
}

type Environment = Readonly<Record<string, string | undefined>>;

function checkedExport(source: string, target?: ReturnType<typeof routes>): Template {
  const template = parse(source) as Template;
  requireSource(
    template?.version === "2.0.0" &&
      Array.isArray(template.devicehub?.Devs) &&
      Array.isArray(template.dtwin?.instances) &&
      Array.isArray(template.dtwin.models) &&
      Array.isArray(template.cc?.instances) &&
      Array.isArray(template.stats?.devices) &&
      Array.isArray(template.analytics2?.Variables) &&
      template.analytics2.Variables.length > 0,
  );
  for (const variable of template.analytics2.Variables) {
    requireSource(variable && ("DBValue" in variable || "Value" in variable));
    for (const key of ["DBValue", "Value"] as const) {
      if (key in variable) requireSource(variable[key] === "{}");
    }
  }
  const remaining = new Map(controllers);
  const devices = new Map<string, string>();
  const registerIds = new Set<string>();
  const twins = new Map(template.dtwin.instances.map((twin) => [twin.name, twin]));
  requireSource(twins.size === template.dtwin.instances.length);
  for (const { Dev, Registers } of template.devicehub.Devs) {
    requireSource(
      Dev?.stopped === true && typeof Dev.id === "string" && Dev.id.trim() && !devices.has(Dev.id),
    );
    requireSource(typeof Dev.name === "string" && Dev.name.trim());
    devices.set(Dev.id, Dev.name);
    const marker = fields(Dev.meta_tags)["miravo"];
    requireSource(typeof marker === "string");
    const asset = /^[^:]+:acme-detroit:acme-detroit-([^:]+)$/.exec(marker)?.[1] ?? "";
    const device = remaining.get(asset);
    requireSource(device && Dev.name === device.deviceName);
    const protocol = device.protocol;
    const settings = fields(Dev.settings);
    requireSource(
      protocol !== "sparkplug" &&
        device.properties.every(({ Key, Value }) => settings[Key] === Value) &&
        typeof Dev.driverId === "string" &&
        Dev.driverId.toUpperCase() === LE_DRIVER_IDS[protocol],
    );
    if (target) {
      const properties = buildLeDeviceHubDeviceProperties(protocol, target.host, target[protocol]);
      for (const { Key, Value } of properties) settings[Key] = Value;
      Dev.settings = typeof Dev.settings === "string" ? JSON.stringify(settings) : settings;
    }
    const tags = checkRegisters(Registers, Dev.id, asset, registerIds);
    const twin = twins.get(Dev.name);
    requireSource(
      twin &&
        Array.isArray(twin.parameters) &&
        Array.isArray(twin.dynamicAttributes) &&
        twin.dynamicAttributes.length > 0,
    );
    const parameters = twin.parameters.filter((p) => p.name === "device");
    requireSource(parameters.length === 1 && parameters[0]?.value === Dev.name);
    const model = template.dtwin.models.find((m) => m.id === twin.modelId);
    requireSource(model && Array.isArray(model.dynamicAttributes));
    const bindings = new Map(model.dynamicAttributes.map((a) => [a.id, a]));
    requireSource(bindings.size === model.dynamicAttributes.length);
    for (const { name, topicExpression, parentId } of twin.dynamicAttributes) {
      const parent = bindings.get(parentId);
      requireSource(parent?.name === name && parent.topicExpression === topicExpression);
      requireSource(topicExpression === `devicehub.alias.{device}.${name}` && tags.has(name));
      bindings.delete(parentId);
    }
    requireSource(bindings.size === 0);
    twins.delete(Dev.name);
    remaining.delete(asset);
  }
  for (const entry of template.stats.devices) {
    requireSource(entry && devices.get(entry.id) === entry.name && devices.delete(entry.id));
  }
  requireSource(remaining.size === 0 && devices.size === 0 && twins.size === 0);
  return template;
}

export function commissioningExport(source: string) {
  const template = checkedExport(source);
  for (const { Dev, Registers } of template.devicehub.Devs) {
    Dev.settings = fields(Dev.settings);
    for (const register of Registers) {
      register.meta = fields(register.meta);
      if (register.settings) register.settings = fields(register.settings);
    }
  }
  return template;
}

function routeTemplate(source: string, env: Environment): Template {
  const target = routes(env);
  const { host } = target;
  const template = checkedExport(source, target);
  const tables = new Set(["downtime_events", "correlation_events"]);
  for (const connector of template.cc.instances) {
    requireSource(connector?.providerId === "postgresql");
    const table = fields(connector.config)["table"];
    requireSource(typeof table === "string" && tables.delete(table));
    connector.config = replaceRoute(
      connector.config,
      { hostname: "postgresql", port: 5432, username: "acme", database: "acme", password: "***" },
      { hostname: host, port: target.postgres },
    );
  }
  requireSource(tables.size === 0);
  if (!env["LE_TSDB_URL"]) {
    const published = new Set<string>();
    for (const { Dev, Registers } of template.devicehub.Devs)
      for (const register of Registers)
        published.add(`devicehub.alias.${Dev.name}.${register.tag_name}`);
    const base = template.cc.instances[0];
    requireSource(base && Array.isArray(template.analytics2.Processors));
    for (const processor of template.analytics2.Processors) {
      if (processor.IsActive && processor.FunctionName === "DataHub Publish") {
        const topic = processor.Config.settings.topic;
        if (topic) published.add(topic);
      }
    }
    const runtime = env["DETROIT_MIRAVO_ID"];
    if (runtime) validateRuntimeId(runtime);
    template.cc.instances.push(
      ...historyConnectors(
        fields(base.config),
        runtime ?? "00000000-0000-0000-0000-000000000000",
        published,
      ),
    );
  }
  return template;
}

export function renderApplianceTemplate(source: string, env: Environment): string {
  return `${JSON.stringify(routeTemplate(source, env), null, 2)}\n`;
}

function renderUpload(source: string, env: Environment): string {
  const id = env["DETROIT_MIRAVO_ID"];
  if (!id) throw new Error("Set DETROIT_MIRAVO_ID from the active plant's /data/miravo/miravo-id.");
  const password = env["POSTGRES_PASSWORD"];
  if (!password?.trim() || ["***", "Miravo@Demo1"].includes(password.trim()))
    throw new Error("Set POSTGRES_PASSWORD to the active Detroit project's database password.");
  const { devicehub, dtwin, analytics2, stats, cc } = bindDetroitIdentity(
    routeTemplate(source, env),
    id,
  );
  for (const connector of cc.instances) {
    connector.config = JSON.stringify({ ...fields(connector.config), password });
  }
  return JSON.stringify({ devicehub, dtwin, analytics2, stats, cc });
}

if (import.meta.path === Bun.main) {
  const [flag, output] = Bun.argv.slice(2);
  if (flag === "--preflight" && Bun.argv.length === 3) {
    const { host } = routes(Bun.env);
    if (
      !Object.values(networkInterfaces())
        .flat()
        .some((a) => a && !a.internal && a.address === host)
    )
      throw new Error(
        "Set DETROIT_HOST to an assigned non-loopback IPv4 address on this Compose host.",
      );
    routeTemplate(await Bun.file(exportPath).text(), Bun.env);
    process.exit(0);
  }
  if ((flag !== "--output" && flag !== "--upload-output") || !output || Bun.argv.length !== 4) {
    throw new Error(
      "Set DETROIT_HOST and run bun scripts/appliance-template.ts --output <masked-preview> or --upload-output <private-temporary-file> (plaintext password; delete after import).",
    );
  }
  const source = await Bun.file(exportPath).text();
  const render = flag === "--upload-output" ? renderUpload : renderApplianceTemplate;
  await writeFile(output, render(source, Bun.env), { flag: "wx", mode: 0o600 });
}
