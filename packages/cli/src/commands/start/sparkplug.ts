import type { Engine } from "@miravo/core";
import type { MiravoTemplate, ProtocolConfig } from "@miravo/shared";
import { ConfigValidationError, SparkplugProtocolConfigSchema } from "@miravo/shared";
import { displayHost } from "../../lib/detached-runtime.ts";
import { parseListenerPort as parsePort } from "./auto-ports.ts";
import type { StartOptions } from "./types.ts";

export function buildSparkplugDefaultConfig(
  template: MiravoTemplate | undefined,
  options: StartOptions,
  factoryName: string,
): Record<string, unknown> {
  const declared = template?.protocols?.sparkplug;
  const external = options.sparkplugUrl ?? Bun.env["MIRAVO_SPARKPLUG_URL"] ?? declared?.external;
  const portEnv = Bun.env["MIRAVO_SPARKPLUG_PORT"];
  const parsed = SparkplugProtocolConfigSchema.safeParse({
    ...declared,
    groupId: options.sparkplugGroup ?? Bun.env["MIRAVO_SPARKPLUG_GROUP"] ?? declared?.groupId,
    edgeNodeId:
      options.sparkplugNode ??
      Bun.env["MIRAVO_SPARKPLUG_NODE"] ??
      declared?.edgeNodeId ??
      factoryName,
    primaryHostId:
      options.sparkplugPrimaryHost ??
      Bun.env["MIRAVO_SPARKPLUG_PRIMARY_HOST"] ??
      declared?.primaryHostId,
    embedded: external !== undefined ? false : declared?.embedded,
    port: options.sparkplugPort ?? (portEnv ? parsePort(portEnv) : declared?.port),
    host: options.sparkplugHost ?? Bun.env["MIRAVO_SPARKPLUG_HOST"] ?? declared?.host,
    external,
    username:
      options.sparkplugUsername ?? Bun.env["MIRAVO_SPARKPLUG_USERNAME"] ?? declared?.username,
    password: Bun.env["MIRAVO_SPARKPLUG_PASSWORD"] ?? declared?.password,
  });
  if (!parsed.success)
    throw new ConfigValidationError({
      message: `Invalid Sparkplug configuration: ${parsed.error.issues.map((issue) => issue.message).join(" ")}`,
      fix: "Check protocols.sparkplug and --sparkplug-* options. Use --sparkplug-url for an external broker.",
    });
  return { name: "sparkplug", enabled: true, ...parsed.data };
}

export function sparkplugEndpoint(config: Record<string, unknown>): string {
  if (config["embedded"] !== false) {
    const host = displayHost(String(config["host"] ?? "127.0.0.1"));
    return `mqtt://${host}:${String(config["port"] ?? 1884)}`;
  }
  const url = new URL(String(config["external"]));
  return `${url.protocol}//${url.host}${url.pathname}`;
}

export function registerSparkplugAdapter(
  engine: Engine,
  config: Record<string, unknown>,
  resolveStartupConfig?: (config: ProtocolConfig) => ProtocolConfig,
): void {
  let previous:
    | { identity: string; adapter: import("@miravo/sparkplug").SparkplugAdapter }
    | undefined;
  engine.registerAvailableAdapter(
    "sparkplug",
    async (resolved) => {
      resolved = resolveStartupConfig?.(resolved) ?? resolved;
      const { SparkplugAdapter } = await import("@miravo/sparkplug");
      const identity = JSON.stringify([resolved["groupId"], resolved["edgeNodeId"]]);
      const adapter =
        previous?.identity === identity
          ? previous.adapter
          : new SparkplugAdapter({
              bus: engine.bus,
              getSnapshot: () => engine.graph.snapshot(),
              writeMember: (assetId, member, value) => {
                const result = engine.runtime.writeMember(assetId, member, value);
                return result.success
                  ? { success: true }
                  : { success: false, error: result.message };
              },
              onError: (error) => engine.bus.emit("engine:error", { error, context: "sparkplug" }),
            });
      await adapter.start(resolved);
      previous = { identity, adapter };
      return {
        adapter,
        endpoint: adapter.endpoint,
        ...(adapter.port !== undefined ? { boundPort: adapter.port } : {}),
      };
    },
    config,
  );
}
