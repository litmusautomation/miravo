import type { AssetGraphSnapshot, AvailableAdapter, Manifest, ManifestTag } from "@miravo/shared";
import { isValidPort } from "@miravo/shared";

interface ManifestInput {
  readonly graph: AssetGraphSnapshot;
  readonly availableAdapters: readonly AvailableAdapter[];
  readonly adapterIntrospection: ReadonlyMap<string, Record<string, unknown>>;
  readonly templateName?: string | undefined;
}

/**
 * Build a unified protocol manifest by joining the asset graph with
 * protocol-specific introspection data from each enabled adapter.
 *
 * The canonical join key is the UNS path (`browsePath/memberName`) for
 * OPC UA and MQTT. Modbus uses `assetId/memberName` since its
 * introspection does not include the full browse path.
 */
export function buildManifest(input: ManifestInput): Manifest {
  const { graph, availableAdapters, adapterIntrospection, templateName } = input;

  const protocols: Record<string, { enabled: boolean; port?: number | undefined }> = {};
  const enabledProtocols: string[] = [];

  for (const adapter of availableAdapters) {
    const port = extractPort(adapter);
    protocols[adapter.name] = { enabled: adapter.enabled, ...(port !== undefined ? { port } : {}) };
    if (adapter.enabled) {
      enabledProtocols.push(adapter.name);
    }
  }

  const byUnsPath = new Map<string, Map<string, Record<string, unknown>>>();
  const byAssetMember = new Map<string, Map<string, Record<string, unknown>>>();

  for (const [adapterName, data] of adapterIntrospection) {
    indexIntrospection(adapterName, data, byUnsPath, byAssetMember);
  }

  const tags: ManifestTag[] = [];
  const assetIds = new Set<string>();

  for (const [id, node] of graph.assets) {
    assetIds.add(id);
    const pathPrefix = node.browsePath.join("/");

    for (const [memberName, def] of node.memberDefs) {
      const unsPath = `${pathPrefix}/${memberName}`;
      const protocolEntries: Record<string, Record<string, unknown>> = {};

      const pathMatch = byUnsPath.get(unsPath);
      if (pathMatch) {
        for (const [protocol, data] of pathMatch) {
          protocolEntries[protocol] = data;
        }
      }

      const modbusKey = `${id}/${memberName}`;
      const modbusMatch = byAssetMember.get(modbusKey);
      if (modbusMatch) {
        for (const [protocol, data] of modbusMatch) {
          protocolEntries[protocol] = data;
        }
      }

      tags.push({
        asset: id,
        browsePath: pathPrefix,
        member: memberName,
        model: node.assetType,
        dataType: def.dataType,
        ...(def.unit !== undefined ? { unit: def.unit } : {}),
        ...(def.euRange !== undefined ? { euRange: def.euRange } : {}),
        access: def.access,
        kind: def.kind,
        protocols: protocolEntries,
      });
    }
  }

  return {
    ...(templateName !== undefined ? { template: templateName } : {}),
    generatedAt: new Date().toISOString(),
    protocols,
    tags,
    summary: {
      totalTags: tags.length,
      totalAssets: assetIds.size,
      enabledProtocols,
    },
  };
}

function extractPort(adapter: AvailableAdapter): number | undefined {
  if (isValidPort(adapter.boundPort) && adapter.boundPort > 0) return adapter.boundPort;
  const config = adapter.config as Record<string, unknown>;
  const port = config["port"];
  if (isValidPort(port) && port > 0) {
    return port;
  }
  const endpoint = adapter.endpoint;
  if (typeof endpoint === "string") {
    try {
      const parsed = new URL(endpoint);
      return parsed.port ? Number(parsed.port) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function indexIntrospection(
  adapterName: string,
  data: Record<string, unknown>,
  byUnsPath: Map<string, Map<string, Record<string, unknown>>>,
  byAssetMember: Map<string, Map<string, Record<string, unknown>>>,
): void {
  if (adapterName === "opcua") {
    indexOpcuaIntrospection(data, byUnsPath);
  } else if (adapterName === "sparkplug") {
    const tags = data["tags"];
    if (Array.isArray(tags))
      for (const value of tags) {
        if (typeof value !== "object" || value === null) continue;
        const tag = value as Record<string, unknown>;
        if (typeof tag["asset"] !== "string" || typeof tag["member"] !== "string") continue;
        const key = `${tag["asset"]}/${tag["member"]}`;
        const protocols = byAssetMember.get(key) ?? new Map<string, Record<string, unknown>>();
        protocols.set("sparkplug", {
          topic: tag["topic"],
          metric: tag["metric"],
          deviceId: tag["asset"],
        });
        byAssetMember.set(key, protocols);
      }
  } else if (adapterName === "mqtt") {
    indexMqttIntrospection(data, byUnsPath);
  } else if (adapterName === "s7") {
    const blocks = data["dataBlocks"];
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (typeof block !== "object" || block === null) continue;
      const db = block as Record<string, unknown>;
      if (typeof db["assetId"] !== "string" || !Array.isArray(db["members"])) continue;
      for (const member of db["members"]) {
        if (typeof member !== "object" || member === null) continue;
        const tag = member as Record<string, unknown>;
        if (typeof tag["memberName"] !== "string") continue;
        const key = `${db["assetId"]}/${tag["memberName"]}`;
        const protocols = byAssetMember.get(key) ?? new Map<string, Record<string, unknown>>();
        protocols.set("s7", {
          dbNumber: db["dbNumber"],
          byteOffset: tag["byteOffset"],
          byteLength: tag["byteLength"],
          address: tag["address"],
          dataType: tag["dataType"],
          access: tag["access"],
        });
        byAssetMember.set(key, protocols);
      }
    }
  } else if (adapterName === "modbus") {
    indexModbusIntrospection(data, byAssetMember);
  }
}

function indexOpcuaIntrospection(
  data: Record<string, unknown>,
  index: Map<string, Map<string, Record<string, unknown>>>,
): void {
  const tags = data["tags"];
  if (!Array.isArray(tags)) return;

  for (const tag of tags) {
    if (typeof tag !== "object" || tag === null) continue;
    const s = tag as Record<string, unknown>;
    const browsePath = s["browsePath"];
    if (typeof browsePath !== "string") continue;

    let pathMap = index.get(browsePath);
    if (!pathMap) {
      pathMap = new Map();
      index.set(browsePath, pathMap);
    }
    pathMap.set("opcua", { nodeId: s["nodeId"] });
  }
}

function indexMqttIntrospection(
  data: Record<string, unknown>,
  index: Map<string, Map<string, Record<string, unknown>>>,
): void {
  const tags = data["tags"];
  if (!Array.isArray(tags)) return;

  for (const tag of tags) {
    if (typeof tag !== "object" || tag === null) continue;
    const s = tag as Record<string, unknown>;
    const topic = s["topic"];
    if (typeof topic !== "string") continue;

    let pathMap = index.get(topic);
    if (!pathMap) {
      pathMap = new Map();
      index.set(topic, pathMap);
    }
    pathMap.set("mqtt", { topic });
  }
}

function indexModbusIntrospection(
  data: Record<string, unknown>,
  index: Map<string, Map<string, Record<string, unknown>>>,
): void {
  const registers = data["registers"];
  if (!Array.isArray(registers)) return;

  for (const reg of registers) {
    if (typeof reg !== "object" || reg === null) continue;
    const r = reg as Record<string, unknown>;
    const asset = r["asset"];
    const member = r["member"];
    if (typeof asset !== "string" || typeof member !== "string") continue;

    const key = `${asset}/${member}`;
    let pathMap = index.get(key);
    if (!pathMap) {
      pathMap = new Map();
      index.set(key, pathMap);
    }
    pathMap.set("modbus", {
      address: r["address"],
      count: r["count"],
      registerType: r["type"],
      access: r["access"],
    });
  }
}
