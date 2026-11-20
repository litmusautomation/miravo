import type {
  AssetGraphSnapshot,
  AssetNodeSnapshot,
  SparkplugProtocolConfig,
} from "@miravo/shared";
import { deviceMetrics } from "./payload.ts";

export function validateGraph(
  graph: AssetGraphSnapshot,
  config: SparkplugProtocolConfig | null,
): void {
  const devices = new Set<string>();
  for (const asset of graph.assets.values()) {
    if (
      asset.id.length === 0 ||
      /[/+#]/u.test(asset.id) ||
      asset.id.includes("\0") ||
      !asset.id.isWellFormed()
    )
      throw new Error(
        `Invalid Sparkplug Device ID ${asset.id}. Use valid UTF-8 without /, +, # or null.`,
      );
    if (devices.has(asset.id.toLowerCase()))
      throw new Error(
        `Sparkplug Device IDs collide at ${asset.id}. Give assets names distinct ignoring case.`,
      );
    devices.add(asset.id.toLowerCase());
    sparkplugTopic(config, "DBIRTH", asset.id);
    sparkplugTopic(config, "DCMD", asset.id);
    const names = new Set<string>();
    for (const name of asset.memberDefs.keys()) {
      if (name.length === 0 || !name.isWellFormed() || name.includes("\0"))
        throw new Error(
          `Invalid Sparkplug metric name on ${asset.id}. Use nonempty valid UTF-8 without null.`,
        );
      if (names.has(name.toLowerCase()))
        throw new Error(
          `Sparkplug metric names collide on ${asset.id}. Give members names distinct ignoring case.`,
        );
      names.add(name.toLowerCase());
    }
    deviceMetrics(asset, true);
  }
}

export function schemaFingerprint(asset: AssetNodeSnapshot): string {
  return JSON.stringify(
    [...asset.memberDefs].map(([name, def]) => [name, def.dataType, def.access]),
  );
}

export function sparkplugTopic(
  config: Pick<SparkplugProtocolConfig, "groupId" | "edgeNodeId"> | null,
  type: string,
  device?: string,
): string {
  const topic = `spBv1.0/${config?.groupId}/${type}/${config?.edgeNodeId}${device === undefined ? "" : `/${device}`}`;
  if (Buffer.byteLength(topic) > 65_535)
    throw new Error(
      "Sparkplug topic exceeds MQTT 65535 byte limit. Shorten group, node or device IDs.",
    );
  return topic;
}

export function deviceCatalogChanged(
  graph: AssetGraphSnapshot,
  devices: ReadonlyMap<string, unknown>,
  schemas: ReadonlyMap<string, string>,
): boolean {
  return [...graph.assets.values()].some(
    (asset) => !devices.has(asset.id) || schemas.get(asset.id) !== schemaFingerprint(asset),
  );
}

export function deviceTags(graph: AssetGraphSnapshot, topic: (id: string) => string) {
  return [...graph.assets.values()].flatMap((asset) =>
    [...asset.memberDefs.keys()].map((member) => ({
      asset: asset.id,
      member,
      topic: topic(asset.id),
      metric: member,
    })),
  );
}
