import { parsePort } from "../../lib/parse.ts";
import type { StartOptions } from "./types.ts";

/** Zero asks a local listener to allocate, without changing other commands' port parsing. */
export function parseListenerPort(value: string): number {
  return value.trim() === "0" ? 0 : parsePort(value);
}

/** Invocation-only overrides, applied both to boot defaults and before restore binds. */
export function startupAdapterConfig<T extends Record<string, unknown>>(
  options: StartOptions,
  name: string,
  config: T,
): T {
  if (!options.autoPorts) return config;
  if ((name === "mqtt" || name === "sparkplug") && config["embedded"] === false) return config;
  const ports = new Map<string, number | undefined>([
    ["mqtt", options.mqttPort],
    ["opcua", options.opcuaPort],
    ["modbus", options.modbusPort],
    ["s7", options.s7Port],
    ["sparkplug", options.sparkplugPort],
  ]);
  if (!ports.has(name)) return config;
  const env = Bun.env[`MIRAVO_${name.toUpperCase()}_PORT`];
  return { ...config, port: ports.get(name) ?? (env ? parseListenerPort(env) : 0) };
}
