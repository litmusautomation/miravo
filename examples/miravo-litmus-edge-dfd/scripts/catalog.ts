import { join } from "node:path";
import { z } from "zod";
import { LE_DRIVER_IDS } from "../../../packages/cli/src/lib/le/le-drivers.ts";
import { catalogSchema, type Signal } from "./evidence.ts";

const equipment = new Map<string, [string, string, Signal["protocol"]]>([
  ["cnc-op10", ["DET-L01-OP10", "Rough machining center", "opcua"]],
  ["cnc-op20", ["DET-L01-OP20", "Finish machining center", "opcua"]],
  ["robot-transfer", ["DET-L01-RB01", "Transfer robot", "opcua"]],
  ["press-op40", ["DET-L01-OP40", "Assembly press", "s7"]],
  ["conveyor-inspect", ["DET-L01-CV01", "Inspection conveyor", "mqtt"]],
  ["robot-pack", ["DET-L01-RB02", "Packing robot", "opcua"]],
  ["compressor-001", ["DET-UTL-AC01", "Shop air compressor", "modbus"]],
  ["chiller-001", ["DET-UTL-CH01", "Process chiller", "s7"]],
  ["pump-coolant", ["DET-UTL-P01", "Coolant pump", "mqtt"]],
  ["vfd-001", ["DET-UTL-VFD01", "Coolant pump drive", "modbus"]],
  ["genset-001", ["DET-UTL-G01", "Standby generator", "modbus"]],
]);

function object<T extends z.ZodRawShape>(shape: T) {
  return z.preprocess(
    (value) => (typeof value === "string" ? JSON.parse(value) : value),
    z.object(shape),
  );
}
const settings = object({
  address: z.string().regex(/^\d+$/).optional(),
  DB: z
    .string()
    .regex(/^[1-9]\d*$/)
    .optional(),
  pollingInterval: z.coerce.number().int().positive().optional(),
});
const register = z.object({
  tag_name: z.string().regex(/^[a-zA-Z0-9_]+$/),
  name: z.string(),
  value_type: z.string(),
  meta: object({
    asset: z.string(),
    uns_path: z.string(),
    unit: z
      .string()
      .regex(/^[\w%/°³²-]+$/)
      .optional(),
  }),
  settings: settings.optional(),
});
const device = z.object({
  Dev: z.object({
    driverId: z.string(),
    meta_tags: object({
      uns_path: z
        .string()
        .regex(/^AcmePrecision\/Detroit\/(Production|Utilities)\/[\w-]+\/[\w-]+$/),
    }),
    settings: object({
      PublishingInterval: z.coerce.number().optional(),
      MaxKeepAliveCount: z.coerce.number().optional(),
    }),
  }),
  Registers: z.array(register).min(1),
});
const template = z.object({
  devicehub: z.object({ Devs: z.array(device).length(equipment.size) }),
});

function address(protocol: Signal["protocol"], reg: z.infer<typeof register>, path: string) {
  const { name, settings, value_type: type } = reg;
  const offset = settings?.address;
  switch (protocol) {
    case "mqtt":
      if (name === path) return path;
      break;
    case "opcua":
      if (name === `ns=1;s=${path}`) return name;
      break;
    case "modbus":
      if (name === "H" && offset && /^(float32|word|uint32)$/.test(type))
        return `H @${offset} ${type}`;
      break;
    case "s7": {
      if (!settings?.DB || !offset) break;
      const db = `DB${settings.DB}`;
      if (name === "DB(bit)" && type === "bool" && Number(offset) % 10 < 8)
        return `${db},DBX${Math.floor(Number(offset) / 10)}.${Number(offset) % 10}`;
      if (name === "DB" && /^(lreal|uint|udint|string)$/.test(type))
        return `${db},${type.toUpperCase()}${offset}`;
      break;
    }
  }
  throw new Error(`Restore the ${protocol} register mapping for ${path}.`);
}

function fallbackUnit(signal: string) {
  if (signal.endsWith("_s") || signal === "ideal_cycle_time" || signal === "actual_cycle_time")
    return "s";
  if (signal === "good_count" || signal === "scrap_count") return "count";
  return null;
}

type Run = Omit<z.infer<typeof catalogSchema>, "signals" | "version" | "origin">;

export function buildCatalog(source: unknown, run: Run) {
  const signals: Signal[] = [];
  const remaining = new Map(equipment);
  for (const { Dev, Registers } of template.parse(source).devicehub.Devs) {
    const assetPath = Dev.meta_tags.uns_path;
    const asset = assetPath.slice(assetPath.lastIndexOf("/") + 1);
    const entry = remaining.get(asset);
    if (!entry || LE_DRIVER_IDS[entry[2]] !== Dev.driverId.toUpperCase())
      throw new Error("Restore one device per Detroit asset with its assigned driver.");
    remaining.delete(asset);
    const [displayTag, label, protocol] = entry;
    for (const reg of Registers) {
      const signal = reg.tag_name;
      const path = `${assetPath}/${signal}`;
      if (reg.meta.asset !== asset || reg.meta.uns_path !== path)
        throw new Error(`Restore the register metadata for ${path}.`);
      let heartbeatMs: number | null;
      if (protocol === "mqtt") {
        heartbeatMs = asset === "pump-coolant" && signal === "elapsed_s" ? 1000 : null;
      } else {
        heartbeatMs =
          protocol === "opcua"
            ? (Dev.settings.PublishingInterval ?? 0) * (Dev.settings.MaxKeepAliveCount ?? 0)
            : (reg.settings?.pollingInterval ?? null);
        if (!heartbeatMs) throw new Error(`Set the polling or keepalive interval for ${path}.`);
      }
      signals.push({
        asset,
        signal,
        displayTag,
        equipment: label,
        protocol,
        path,
        unit: reg.meta.unit ?? fallbackUnit(signal),
        route: address(protocol, reg, path),
        update: protocol === "mqtt" || protocol === "opcua" ? "on-change" : "periodic",
        heartbeatMs,
      });
    }
  }
  signals.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return catalogSchema.parse({ version: 1, origin: "miravo:acme-detroit", ...run, signals });
}

if (import.meta.main) {
  const [runId, startedAt, clock, file = join(import.meta.dir, "../le-setup/le-template.json")] =
    Bun.argv.slice(2);
  if (
    !runId ||
    !startedAt ||
    (clock !== "live" && clock !== "accelerated" && clock !== "fixture") ||
    Bun.argv.length > 6
  )
    throw new Error(
      "Usage: bun scripts/catalog.ts RUN_UUID UTC_START live|accelerated|fixture [LOCAL_EXPORT.json]",
    );
  const catalog = buildCatalog(await Bun.file(file).json(), { runId, startedAt, clock });
  console.log(JSON.stringify(catalog, null, 2));
}
