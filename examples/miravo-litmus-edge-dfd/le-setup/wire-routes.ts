import { isIPv4 } from "node:net";

const plan = [
  [
    "opcua",
    "cnc-op10",
    4840,
    14840,
    ["vibration_x", "bearing_temp", "scheduled_time_s", "time_off_shift_s"],
  ],
  ["modbus", "compressor-001", 502, 1502, ["header_pressure", "vibration"]],
  ["s7", "press-op40", 102, 1102, ["oil_temperature", "scheduled_time_s", "time_off_shift_s"]],
  ["mqtt", "pump-coolant", 1883, 11883, ["elapsed_s"]],
] as const;

interface Register {
  name: string;
  tag_name: string;
  value_type: string;
  meta: { asset: string; unit?: string; uns_path: string };
  settings?: Record<string, string>;
}

interface WireExport {
  devicehub: {
    Devs: { Dev: { name: string; settings: Record<string, string> }; Registers: Register[] }[];
  };
}

export interface WireRoute {
  protocol: (typeof plan)[number][0];
  source: string;
  host: string;
  port: number;
  points: { tag: string; address: string; unit: string }[];
}

function requireRoute(ok: unknown, source: string): asserts ok {
  if (!ok)
    throw new Error(
      `Invalid simulated route for ${source}. Restore the Detroit export and verify its register plan.`,
    );
}

function address(protocol: WireRoute["protocol"], register: Register) {
  const { name, meta, settings, value_type: type } = register;
  switch (protocol) {
    case "mqtt":
      requireRoute(type === "string" && name === meta.uns_path && !/[+#\0]/.test(name), meta.asset);
      return name;
    case "opcua":
      requireRoute(type === "float64" && name === `ns=1;s=${meta.uns_path}`, meta.asset);
      return name;
    case "modbus":
      requireRoute(
        name === "H" &&
          type === "float32" &&
          settings?.endianness === "AB CD" &&
          /^\d+$/.test(settings.address) &&
          Number(settings.address) <= 65534,
        meta.asset,
      );
      return settings.address;
    case "s7":
      requireRoute(
        name === "DB" &&
          type === "lreal" &&
          settings &&
          /^[1-9]\d*$/.test(settings.DB) &&
          Number(settings.DB) <= 65535 &&
          /^\d+$/.test(settings.address) &&
          Number(settings.address) <= 65528,
        meta.asset,
      );
      return `DB${settings.DB},LREAL${settings.address}`;
  }
}

export function wireRoutes(
  source: unknown,
  lab?: Readonly<Record<string, string | undefined>>,
): WireRoute[] {
  const host = lab?.DETROIT_HOST ?? "";
  if (
    lab &&
    (!isIPv4(host) || Number(host.split(".")[0]) === 0 || Number(host.split(".")[0]) >= 224)
  ) {
    throw new Error(
      "Set DETROIT_HOST to the approved Miravo simulation host's explicit IPv4 address.",
    );
  }
  const used = new Set<number>();
  return plan.map(([protocol, asset, internal, published, tags]) => {
    const alias = `${protocol === "mqtt" ? "mqtt" : asset}.det.acme.internal`;
    const devices = (source as WireExport)?.devicehub?.Devs?.filter(
      ({ Dev }) => Dev.name === `acme_detroit_${asset.replaceAll("-", "_")}`,
    );
    const device = devices?.[0];
    const s = device?.Dev.settings;
    requireRoute(devices?.length === 1 && device && s, asset);
    if (protocol === "opcua") requireRoute(s.ServerURL === `opc.tcp://${alias}:${internal}`, asset);
    else if (protocol === "mqtt")
      requireRoute(
        s.Address === alias &&
          s.BrokerAddress === alias &&
          s.Port === String(internal) &&
          s.EnableTLS === "1",
        asset,
      );
    else {
      requireRoute(s.networkAddress === alias && s.networkPort === String(internal), asset);
      requireRoute(
        protocol === "s7"
          ? s.slotNumber === "1"
          : s.stationId === "0" && s["Zero-Based Addressing"] === "1",
        asset,
      );
    }
    const key = `DETROIT_${protocol.toUpperCase()}_PORT`;
    const raw = lab?.[key] ?? String(lab ? published : internal);
    const port = Number(raw);
    if (!/^[1-9]\d{0,4}$/.test(raw) || port > 65535 || used.has(port))
      throw new Error(`Set ${key} to a distinct port from 1 to 65535.`);
    used.add(port);
    const points = tags.map((tag) => {
      const matches = device.Registers.filter((r) => r.tag_name === tag);
      const reg = matches[0];
      requireRoute(
        matches.length === 1 &&
          reg?.meta.asset === asset &&
          reg.meta.uns_path.endsWith(`/${asset}/${tag}`),
        `${asset}/${tag}`,
      );
      return {
        tag,
        address: address(protocol, reg),
        unit: reg.meta.unit ?? (tag.endsWith("_s") ? "s" : "unknown"),
      };
    });
    return { protocol, source: `acme-detroit-${asset}`, host: lab ? host : alias, port, points };
  });
}
