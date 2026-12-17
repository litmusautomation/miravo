import { MiravoError } from "./errors.ts";

export const MIRAVO_VERSION = "0.19.0";

export const MIRAVO_URL = "https://miravo.litmus.io";
/** Credit line stamped on every file Miravo generates and shown in the console. */
export const MIRAVO_ATTRIBUTION = `Powered by Miravo — ${MIRAVO_URL}`;

export const DEFAULT_TICK_INTERVAL_MS = 1000;
/** Smallest scheduler tick interval the engine accepts. */
export const MIN_TICK_INTERVAL_MS = 10;
export const DEFAULT_MQTT_PORT = 1883;
export const DEFAULT_OPCUA_PORT = 4840;
export const DEFAULT_MODBUS_PORT = 1502;
export const DEFAULT_S7_PORT = 1102;
export const DEFAULT_PORT_BY_PROTOCOL = {
  mqtt: DEFAULT_MQTT_PORT,
  sparkplug: 1884,
  opcua: DEFAULT_OPCUA_PORT,
  modbus: DEFAULT_MODBUS_PORT,
  s7: DEFAULT_S7_PORT,
} as const;
export const MIN_PORT = 1;
export const MAX_PORT = 65535;
export function isValidPort(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= MIN_PORT && value <= MAX_PORT
  );
}
export const DEFAULT_TIME_MODE = "real-time" as const;
export const DEFAULT_TIME_MULTIPLIER = 1;
export const DEFAULT_VARIATION = 0;

export const MAX_ASSET_COUNT = 10_000;
export const MAX_MEMBERS_PER_MODEL = 1_000;
export const MAX_ASSET_ID_INPUT_LENGTH = 120;
/** Absolute hard ceiling for `settings.limits.max_asset_count`. Also caps runtime spawn calls so a buggy programmatic caller cannot exhaust memory. */
export const MAX_CONFIGURABLE_ASSET_COUNT = 1_000_000;
/** Absolute hard ceiling for `settings.limits.max_members_per_model`. */
export const MAX_CONFIGURABLE_MEMBERS_PER_MODEL = 100_000;
export const IDENTIFIER_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

/** Matches `$param.name` parameter references in model defaults and generator configs. */
export const PARAM_REFERENCE_REGEX = /^\$param\.(\S+)$/;

/** Member data types that represent numeric values. */
export const NUMERIC_DATA_TYPES: ReadonlySet<string> = new Set([
  "Double",
  "Float",
  "Int32",
  "UInt16",
  "UInt32",
]);

export const TEMPLATE_KIND = "MiravoTemplate" as const;
export const CONFIG_VERSION = "1" as const;

export const ASSET_MODEL_FILE_EXTENSION = ".asset.yaml";
export const TEMPLATE_FILE_EXTENSION = ".miravo.yaml";

export const BUILTIN_TEMPLATE_BUNDLES_DIR = "templates";
export const BUILTIN_MODELS_DIR = "models";
export const MIRAVO_HOME_ENV = "MIRAVO_HOME";

function guardTopicName(name: string): void {
  if (name.includes("/") || name.includes("+") || name.includes("#")) {
    throw new MiravoError(
      `Invalid factory name "${name}" in topic factory.`,
      "Rename the factory without '/', '+', or '#'. Example: factory-01.",
    );
  }
}

export function controlTopicMetrics(name: string): string {
  guardTopicName(name);
  return `$miravo/${name}/metrics`;
}

export function controlTopicState(name: string): string {
  guardTopicName(name);
  return `$miravo/${name}/state`;
}

export const DEFAULT_METRICS_PUBLISH_TICKS = 5;
export const DEFAULT_STATE_PUBLISH_TICKS = 30;

export const CONTROL_CMD_TIMEOUT_MS = 5_000;
export const CONTROL_STATUS_TIMEOUT_MS = 5_000;
