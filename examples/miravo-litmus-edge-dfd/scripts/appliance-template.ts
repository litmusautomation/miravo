import { writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { LE_DRIVER_IDS } from "../../../packages/cli/src/lib/le/le-drivers.ts";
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

const controllers = new Map<string, "opcua" | "s7" | "modbus" | "mqtt">([
  ["cnc-op10", "opcua"],
  ["cnc-op20", "opcua"],
  ["robot-transfer", "opcua"],
  ["robot-pack", "opcua"],
  ["chiller-001", "s7"],
  ["press-op40", "s7"],
  ["compressor-001", "modbus"],
  ["genset-001", "modbus"],
  ["vfd-001", "modbus"],
  ["conveyor-inspect", "mqtt"],
  ["pump-coolant", "mqtt"],
]);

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
  requireSource(Array.isArray(registers) && registers.length > 0);
  const tags = new Set<string>();
  for (const register of registers) {
    requireSource(register?.deviceId === owner && fields(register.meta)["asset"] === asset);
    const { id, tag_name: tag } = register;
    requireSource(typeof id === "string" && id.trim() && !ids.has(id));
    requireSource(typeof tag === "string" && tag.trim() && !tags.has(tag));
    ids.add(id);
    tags.add(tag);
  }
  return tags;
}

type Environment = Readonly<Record<string, string | undefined>>;

function routeTemplate(source: string, env: Environment): Template {
  const target = routes(env);
  const { host } = target;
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
  const published = new Set<string>();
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
    const protocol = remaining.get(asset);
    requireSource(
      protocol &&
        typeof Dev.driverId === "string" &&
        Dev.driverId.toUpperCase() === LE_DRIVER_IDS[protocol],
    );
    const tags = checkRegisters(Registers, Dev.id, asset, registerIds);
    for (const tag of tags) published.add(`devicehub.alias.${Dev.name}.${tag}`);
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
    const alias = `${asset}.det.acme.internal`;
    const port = String(target[protocol]);
    switch (protocol) {
      case "opcua":
        Dev.settings = replaceRoute(
          Dev.settings,
          { ServerURL: `opc.tcp://${alias}:4840` },
          { ServerURL: `opc.tcp://${host}:${port}` },
        );
        break;
      case "mqtt":
        Dev.settings = replaceRoute(
          Dev.settings,
          {
            Address: "mqtt.det.acme.internal",
            BrokerAddress: "mqtt.det.acme.internal",
            Port: "1883",
          },
          { Address: host, BrokerAddress: host, Port: port },
        );
        break;
      case "modbus":
      case "s7":
        Dev.settings = replaceRoute(
          Dev.settings,
          { networkAddress: alias, networkPort: protocol === "s7" ? "102" : "502" },
          { networkAddress: host, networkPort: port },
        );
        break;
      default: {
        const unsupported: never = protocol;
        throw new Error(`Update the appliance mapping for ${unsupported}.`);
      }
    }
  }
  for (const entry of template.stats.devices) {
    requireSource(entry && devices.get(entry.id) === entry.name && devices.delete(entry.id));
  }
  requireSource(devices.size === 0 && twins.size === 0);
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
  requireSource(remaining.size === 0 && tables.size === 0);
  if (!env["LE_TSDB_URL"]) {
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
  if (!password?.trim() || password.trim() === "***")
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
  if ((flag !== "--output" && flag !== "--upload-output") || !output || Bun.argv.length !== 4) {
    throw new Error(
      "Set DETROIT_HOST and run bun scripts/appliance-template.ts --output <masked-preview> or --upload-output <private-temporary-file> (plaintext password; delete after import).",
    );
  }
  const source = await Bun.file(join(import.meta.dir, "../le-setup/le-template.json")).text();
  const render = flag === "--upload-output" ? renderUpload : renderApplianceTemplate;
  await writeFile(output, render(source, Bun.env), { flag: "wx", mode: 0o600 });
}
