import type { ProtocolConfig } from "@miravo/shared";
import {
  MiravoError,
  ModbusProtocolConfigSchema,
  MQTTProtocolConfigSchema,
  OPCUAProtocolConfigSchema,
  S7ProtocolConfigSchema,
  SparkplugProtocolConfigSchema,
} from "@miravo/shared";

const OPTIONAL_FIELDS = new Set(["external", "username", "password", "primaryHostId", "reconnect"]);

/** Resolve a connection edit without exposing secrets or interrupting the running adapter. */
export function resolveConnectionConfig(
  name: string,
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): ProtocolConfig {
  if (name === "opcua" || name === "modbus" || name === "s7") {
    const { name: _name, enabled: _enabled, factoryName, mappingId, ...saved } = current;
    const fields = { ...saved, ...patch };
    const schema =
      name === "opcua"
        ? OPCUAProtocolConfigSchema
        : name === "modbus"
          ? ModbusProtocolConfigSchema
          : S7ProtocolConfigSchema;
    const parsed = schema.safeParse(fields);
    if (!parsed.success || !parsed.data.host.trim()) {
      throw new MiravoError(
        `Invalid ${name} configuration.`,
        "Check the bind address, port and advanced settings before applying again.",
      );
    }
    return { ...current, ...parsed.data, name, enabled: true };
  }
  if (name !== "mqtt" && name !== "sparkplug") {
    throw new MiravoError(
      `Adapter "${name}" does not support connection configuration.`,
      "Use configuration for MQTT, Sparkplug, OPC UA, Modbus or S7.",
    );
  }
  const config = { ...current, ...patch };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null && OPTIONAL_FIELDS.has(key)) config[key] = undefined;
  }
  if (config["embedded"] === true) {
    if (typeof config["host"] === "string" && !config["host"].trim()) {
      throw new MiravoError(
        "Invalid bind address.",
        "Enter a non-empty host or IP address before applying again.",
      );
    }
    for (const key of ["external", "username", "password"]) config[key] = undefined;
  } else {
    const external = config["external"];
    if (typeof external !== "string" || !URL.canParse(external)) {
      throw new MiravoError(
        "Invalid broker URL.",
        "Enter an mqtt://, mqtts://, ws:// or wss:// broker URL.",
      );
    }
    const url = new URL(external);
    if (
      !["mqtt:", "mqtts:", "ws:", "wss:"].includes(url.protocol) ||
      !url.hostname ||
      (Object.hasOwn(patch, "external") && (url.username || url.password))
    ) {
      throw new MiravoError(
        "Invalid broker URL.",
        "Use an mqtt://, mqtts://, ws:// or wss:// URL without credentials; enter credentials in their separate fields.",
      );
    }
    const previousUrl =
      typeof current["external"] === "string" && URL.canParse(current["external"])
        ? new URL(current["external"])
        : null;
    if (
      external !== current["external"] &&
      (current["username"] ||
        current["password"] ||
        previousUrl?.username ||
        previousUrl?.password) &&
      !(Object.hasOwn(patch, "username") && Object.hasOwn(patch, "password"))
    ) {
      throw new MiravoError(
        "Broker changed while credentials are configured.",
        "Replace both credential fields or explicitly clear both before connecting to a different broker.",
      );
    }
    if (Object.hasOwn(patch, "username") || Object.hasOwn(patch, "password")) {
      url.username = "";
      url.password = "";
      config["external"] = url.toString();
    }
  }
  const { name: _name, enabled: _enabled, ...fields } = config;
  const parsed =
    name === "mqtt"
      ? MQTTProtocolConfigSchema.safeParse(fields)
      : SparkplugProtocolConfigSchema.safeParse(fields);
  if (!parsed.success) {
    throw new MiravoError(
      `Invalid ${name === "mqtt" ? "MQTT" : "Sparkplug"} connection configuration.`,
      name === "sparkplug"
        ? "Check broker settings and credentials; use non-empty Group ID and Node ID without /, +, # or NUL. Remove an unused Primary Host ID."
        : "Check broker settings, port (0–65535) and credentials; a password requires a username.",
    );
  }
  return { ...config, ...parsed.data, name, enabled: true };
}
