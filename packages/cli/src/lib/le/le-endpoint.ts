/**
 * LE endpoint resolution.
 *
 * Determines the host:port that LE devices should use to reach
 * Miravo's protocol servers.
 */

import type { IntegrationExposedPorts, ProtocolName } from "@miravo/shared";
import {
  DEFAULT_PORT_BY_PROTOCOL,
  isValidPort,
  MiravoError,
  ProtocolNameSchema,
} from "@miravo/shared";

interface EndpointInfo {
  readonly host: string;
  readonly port: number;
}

export type ProtocolPortSource = "live" | "template" | "default";

interface ResolvedProtocolPort {
  readonly port: number;
  readonly source: ProtocolPortSource;
}

interface ProtocolPortConfigOptions {
  readonly template?:
    | {
        readonly mqtt?: { readonly port?: number | undefined } | undefined;
        readonly opcua?: { readonly port?: number | undefined } | undefined;
        readonly modbus?: { readonly port?: number | undefined } | undefined;
        readonly s7?: { readonly port?: number | undefined } | undefined;
      }
    | undefined;
  readonly live?: Partial<Record<ProtocolName, number>> | undefined;
}

export function resolveProtocolPort(
  protocol: ProtocolName,
  options?: ProtocolPortConfigOptions,
): ResolvedProtocolPort {
  if (protocol === "sparkplug")
    throw new MiravoError(
      "Sparkplug B is not supported by Litmus Edge export.",
      "Select opcua, modbus, mqtt or s7.",
    );
  const livePort = options?.live?.[protocol];
  const templatePort = options?.template?.[protocol]?.port;
  const defaultPort = DEFAULT_PORT_BY_PROTOCOL[protocol];

  if (livePort !== undefined && livePort !== (templatePort ?? defaultPort)) {
    return { port: livePort, source: "live" };
  }
  if (templatePort !== undefined) return { port: templatePort, source: "template" };
  return { port: defaultPort, source: "default" };
}

const ASSET_HOST_TOKEN = "{asset}";
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * The host one LE device dials. `{asset}` in the source hostname gives every asset its own
 * controller name (`{asset}.plant.internal`); MQTT devices share the plant broker (`mqtt.plant.internal`).
 */
export function resolveSourceHost(
  sourceHostname: string,
  assetId: string,
  protocol: ProtocolName,
): string {
  if (!sourceHostname.includes(ASSET_HOST_TOKEN)) return sourceHostname;
  const label = protocol === "mqtt" ? "mqtt" : assetId;
  const host = sourceHostname.replaceAll(ASSET_HOST_TOKEN, label);
  if (host.length > 253 || !host.split(".").every((part) => DNS_LABEL.test(part)))
    throw new MiravoError(
      `Asset "${assetId}" cannot fill {asset} in the source hostname "${sourceHostname}": "${host}" is not a valid hostname.`,
      "Every dot-separated part must be letters, digits and inner hyphens, at most 63 characters: shorten the asset id or the hostname around {asset}, or drop {asset}.",
    );
  return host;
}

export function formatEndpoint(info: EndpointInfo): string {
  return `${info.host}:${info.port}`;
}

/** Parse repeated `--exposed-port <protocol=port>` values (host-mapped ports LE should dial). */
export function parseExposedPorts(
  values: readonly string[] | undefined,
): IntegrationExposedPorts | undefined {
  if (!values?.length) return undefined;
  const result: Partial<Record<ProtocolName, number>> = {};
  for (const value of values) {
    const [rawProtocol, rawPort] = value.split("=");
    const protocol = ProtocolNameSchema.safeParse(rawProtocol);
    const port = Number(rawPort);
    if (!protocol.success || !isValidPort(port)) {
      throw new MiravoError(
        `Invalid --exposed-port "${value}".`,
        "Use --exposed-port <protocol>=<port>, e.g. --exposed-port modbus=5502.",
      );
    }
    result[protocol.data] = port;
  }
  return result;
}
