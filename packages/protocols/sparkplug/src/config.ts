import type { ProtocolConfig, SparkplugProtocolConfig } from "@miravo/shared";
import { SparkplugProtocolConfigSchema } from "@miravo/shared";

export function prepareConfig(previous: SparkplugProtocolConfig | null, config: ProtocolConfig) {
  const { name: _name, enabled: _enabled, ...specific } = config;
  const current = SparkplugProtocolConfigSchema.parse(specific);
  const identityChanged =
    previous !== null &&
    (previous.groupId !== current.groupId || previous.edgeNodeId !== current.edgeNodeId);
  const hostChanged =
    identityChanged ||
    previous === null ||
    previous.primaryHostId !== current.primaryHostId ||
    previous.embedded !== current.embedded ||
    previous.external !== current.external ||
    previous.host !== current.host ||
    previous.port !== current.port;
  return { current, hostChanged };
}

export function publicEndpoint(endpoint: string): string {
  if (!endpoint) return "";
  const url = new URL(endpoint);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString();
}
