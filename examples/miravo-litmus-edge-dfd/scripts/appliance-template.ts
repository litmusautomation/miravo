import { writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { LE_DRIVER_IDS } from "../../../packages/cli/src/lib/le/le-drivers.ts";

type Fields = Record<string, unknown>;
interface Device {
  id: string;
  driverId: string;
  stopped: boolean;
  meta_tags: Fields | string;
  settings: Fields | string;
}
interface Template {
  version: string;
  devicehub: { Devs: { Dev: Device }[] };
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

export function renderApplianceTemplate(
  source: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const target = routes(env);
  const { host } = target;
  const template = parse(source) as Template;
  requireSource(
    template?.version === "2.0.0" &&
      Array.isArray(template.devicehub?.Devs) &&
      Array.isArray(template.cc?.instances),
  );
  const remaining = new Map(controllers);
  const ids = new Set<string>();
  for (const { Dev } of template.devicehub.Devs) {
    requireSource(Dev?.stopped === true && Dev.id && !ids.has(Dev.id));
    ids.add(Dev.id);
    const marker = fields(Dev.meta_tags)["miravo"];
    requireSource(typeof marker === "string");
    const asset = /^[^:]+:acme-detroit:acme-detroit-([^:]+)$/.exec(marker)?.[1] ?? "";
    const protocol = remaining.get(asset);
    requireSource(
      protocol &&
        typeof Dev.driverId === "string" &&
        Dev.driverId.toUpperCase() === LE_DRIVER_IDS[protocol],
    );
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
  const tables = new Set(["downtime_events", "correlation_events"]);
  for (const connector of template.cc.instances) {
    requireSource(connector?.providerId === "postgresql");
    const table = fields(connector.config)["table"];
    requireSource(typeof table === "string" && tables.delete(table));
    connector.config = replaceRoute(
      connector.config,
      { hostname: "postgresql", port: 5432, password: "***" },
      { hostname: host, port: target.postgres },
    );
  }
  requireSource(remaining.size === 0 && tables.size === 0);
  return `${JSON.stringify(template, null, 2)}\n`;
}

if (import.meta.path === Bun.main) {
  const [flag, output] = Bun.argv.slice(2);
  if (flag !== "--output" || !output || Bun.argv.length !== 4) {
    throw new Error(
      "Run DETROIT_HOST=<lab-ip> bun scripts/appliance-template.ts --output <new-temporary-file>",
    );
  }
  const source = await Bun.file(join(import.meta.dir, "../le-setup/le-template.json")).text();
  await writeFile(output, renderApplianceTemplate(source, Bun.env), { flag: "wx", mode: 0o600 });
}
