import { MiravoError } from "@miravo/shared";
import type { ConsolaInstance } from "consola";
import { createConsola } from "consola";
import { colors, stripAnsi } from "consola/utils";

type LogFormat = "pretty" | "json";
type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVEL_MAP: Readonly<Record<LogLevel, number>> = {
  debug: 4,
  info: 3,
  warn: 2,
  error: 0,
};

/**
 * Aligned with Miravo brand palette (packages/shared/src/brand.css):
 *   engine     → yellow       brand primary #e5a218 (amber)
 *   mqtt       → green        brand success #10b981 (emerald)
 *   opcua      → blue         brand chart-3 #3b82f6
 *   modbus     → cyan         brand info    #38bdf8 (sky blue)
 *   config     → gray         low-priority setup messages
 *   lifecycle  → magenta      brand chart-4 #8b5cf6 (violet)
 *   fault      → redBright    brand destructive #f43f5e (rose)
 *   control    → blueBright   lighter blue, distinct from opcua
 *   integration   → greenBright  LE apply/cleanup operations
 */
const TAG_COLORS: Readonly<Record<string, (s: string) => string>> = {
  engine: colors.yellow,
  mqtt: colors.green,
  opcua: colors.blue,
  modbus: colors.cyan,
  s7: colors.cyan,
  config: colors.gray,
  lifecycle: colors.magenta,
  fault: colors.redBright,
  control: colors.blueBright,
  integration: colors.greenBright,
};

const TAG_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  engine: "Engine",
  mqtt: "MQTT",
  opcua: "OPC UA",
  modbus: "Modbus",
  s7: "S7",
  config: "Config",
  lifecycle: "Lifecycle",
  fault: "Fault",
  control: "Control",
  integration: "Integration",
};

/**
 * Root consola logger for the Miravo CLI.
 * `fancy: true` enables icons and color when a TTY is available.
 * consola automatically disables styling in non-TTY environments.
 *
 * We wrap the default FancyReporter to:
 * - Prepend a space to the first arg (breathing room after Unicode icons)
 * - Color-code tags by domain (engine=cyan, mqtt=green, etc.)
 */
export const logger: ConsolaInstance = createConsola({
  ...({ fancy: true } as Record<string, unknown>),
  formatOptions: { date: true },
});

interface ReporterLogObject {
  date?: Date;
  level: number;
  type?: string;
  tag?: string;
  args: unknown[];
}

function isForceColorEnabled(): boolean {
  const value = Bun.env["CLICOLOR_FORCE"];
  return value !== undefined && value !== "" && value !== "0";
}

/** True when ANSI styling must be removed for a stream (--plain, NO_COLOR, non-TTY, TERM=dumb). */
export function shouldStripForStream(streamIsTTY: boolean): boolean {
  if (_plainOutput) return true;
  if (Bun.env["TERM"] === "dumb") return true;
  if (Bun.env["NO_COLOR"] !== undefined && Bun.env["NO_COLOR"] !== "") return true;
  if (isForceColorEnabled()) return false;
  return !streamIsTTY;
}

function renderOutputArg(arg: unknown, stripStyles: boolean): string {
  if (arg instanceof Error) {
    return stripStyles ? stripAnsi(arg.message) : arg.message;
  }
  if (typeof arg === "string") {
    return stripStyles ? stripAnsi(arg) : arg;
  }
  if (typeof arg === "object" && arg !== null) {
    try {
      const serialized = JSON.stringify(arg);
      return stripStyles ? stripAnsi(serialized) : serialized;
    } catch {
      const fallback = String(arg);
      return stripStyles ? stripAnsi(fallback) : fallback;
    }
  }
  const text = String(arg);
  return stripStyles ? stripAnsi(text) : text;
}

function writeStream(
  stream: NodeJS.WriteStream,
  args: readonly unknown[],
  stripStyles: boolean,
): void {
  if (args.length === 0) {
    stream.write("\n");
    return;
  }

  const line = args.map((arg) => renderOutputArg(arg, stripStyles)).join(" ");
  stream.write(`${line}\n`);
}

function reporterType(logObj: ReporterLogObject): string {
  return typeof logObj.type === "string" ? logObj.type : levelToString(logObj.level);
}

function buildLevelPrefix(type: string): string | undefined {
  switch (type) {
    case "error":
    case "fatal":
      return colors.red("error");
    case "warn":
      return colors.yellow("warn");
    case "success":
      return colors.green("success");
    case "start":
      return colors.cyan("start");
    default:
      return undefined;
  }
}

function buildPrettyArgs(logObj: ReporterLogObject): unknown[] {
  const args = [...logObj.args];
  const parts: string[] = [];
  const levelPrefix = buildLevelPrefix(reporterType(logObj));
  if (levelPrefix) {
    parts.push(levelPrefix);
  }

  if (logObj.tag) {
    const rawTag = logObj.tag;
    const displayName = TAG_DISPLAY_NAMES[rawTag] ?? rawTag;
    const colorFn = TAG_COLORS[rawTag] ?? colors.gray;
    parts.push(`${colorFn(displayName)}${colors.dim(":")}`);
  }

  if (parts.length > 0) {
    if (args.length > 0 && typeof args[0] === "string") {
      args[0] = `${parts.join(" ")} ${args[0]}`;
    } else {
      args.unshift(parts.join(" "));
    }
  }

  return args;
}

const prettyReporter = {
  log(logObj: ReporterLogObject) {
    writeStream(
      process.stderr,
      buildPrettyArgs(logObj),
      shouldStripForStream(process.stderr.isTTY),
    );
  },
};

function normalizeMessageArgs(args: readonly unknown[]): string {
  return args
    .map((arg) => {
      if (arg instanceof Error) return arg.message;
      if (typeof arg === "string") return stripAnsi(arg);
      if (typeof arg === "object" && arg !== null) {
        try {
          return stripAnsi(JSON.stringify(arg));
        } catch {
          return stripAnsi(String(arg));
        }
      }
      return stripAnsi(String(arg));
    })
    .join(" ")
    .trim();
}

function levelToString(level: number): "trace" | "debug" | "info" | "warn" | "error" | "fatal" {
  if (level >= 5) return "trace";
  if (level === 4) return "debug";
  if (level === 3) return "info";
  if (level === 2) return "warn";
  if (level === 1) return "warn";
  if (level === 0) return "error";
  return "fatal";
}

const jsonReporter = {
  log(logObj: ReporterLogObject) {
    const errorArg = logObj.args.find((arg) => arg instanceof Error);
    const metadataArg = logObj.args.find(
      (arg) => typeof arg === "object" && arg !== null && !(arg instanceof Error),
    );
    const level = reporterType(logObj);
    const entry = {
      ts: (logObj.date ?? new Date()).toISOString(),
      level,
      type: logObj.type ?? "log",
      ...(logObj.tag ? { tag: stripAnsi(logObj.tag) } : {}),
      ...(runtimeLogContext.factoryName ? { factoryName: runtimeLogContext.factoryName } : {}),
      ...(runtimeLogContext.processId ? { processId: runtimeLogContext.processId } : {}),
      message: normalizeMessageArgs(logObj.args),
      ...(errorArg instanceof Error
        ? {
            error: {
              name: errorArg.name,
              message: errorArg.message,
              stack: errorArg.stack,
            },
          }
        : {}),
      ...(metadataArg !== undefined ? { metadata: metadataArg } : {}),
    };
    try {
      process.stderr.write(`${JSON.stringify(entry)}\n`);
    } catch {
      const { metadata, ...safeEntry } = entry as Record<string, unknown>;
      process.stderr.write(`${JSON.stringify({ ...safeEntry, metadata: "[unserializable]" })}\n`);
    }
  },
};

/** Engine lifecycle and tick events. */
export const engineLog: ConsolaInstance = logger.withTag("engine");

/** MQTT adapter connection, publish, and broker events. */
export const mqttLog: ConsolaInstance = logger.withTag("mqtt");

/** Config loading, parsing, and validation events. */
export const configLog: ConsolaInstance = logger.withTag("config");

/** Asset lifecycle stage transitions. */
export const lifecycleLog: ConsolaInstance = logger.withTag("lifecycle");

/** Fault trigger and clear events. */
export const faultLog: ConsolaInstance = logger.withTag("fault");

/** OPC UA adapter connection and server events. */
export const opcuaLog: ConsolaInstance = logger.withTag("opcua");

/** Modbus TCP adapter connection and server events. */
export const modbusLog: ConsolaInstance = logger.withTag("modbus");
const s7Log: ConsolaInstance = logger.withTag("s7");

/** Control plane status and command routing events. */
export const controlLog: ConsolaInstance = logger.withTag("control");

/** Litmus Edge integration apply/cleanup operation events. */
export const integrationLog: ConsolaInstance = logger.withTag("integration");

/** Route an adapter name to its dedicated logger. Falls back to engineLog for unknown names. */
export function adapterLogger(name: string): ConsolaInstance {
  if (name === "mqtt") return mqttLog;
  if (name === "opcua") return opcuaLog;
  if (name === "modbus") return modbusLog;
  if (name === "s7") return s7Log;
  return engineLog;
}

const allLoggers: ConsolaInstance[] = [
  logger,
  engineLog,
  mqttLog,
  opcuaLog,
  modbusLog,
  s7Log,
  configLog,
  lifecycleLog,
  faultLog,
  controlLog,
  integrationLog,
];

function applyLogReporter(format: LogFormat): void {
  const reporter = format === "json" ? jsonReporter : prettyReporter;
  for (const l of allLoggers) {
    l.setReporters([reporter]);
  }
}

interface LoggerOptions {
  readonly verbose?: boolean | undefined;
  readonly quiet?: boolean | undefined;
  readonly debug?: boolean | undefined;
  readonly plain?: boolean | undefined;
  readonly logFormat?: LogFormat | undefined;
  readonly logLevel?: LogLevel | undefined;
}

let _outputSuppressed = false;
let _plainOutput = false;
let _locked = false;
let _logFormat: LogFormat = "pretty";
let _debugMode = Bun.env["MIRAVO_DEBUG"] === "1";
const runtimeLogContext: { factoryName: string | undefined; processId: string | undefined } = {
  factoryName: undefined,
  processId: undefined,
};

export function parseLogFormat(raw: string): LogFormat {
  if (raw === "pretty" || raw === "json") return raw;
  throw new MiravoError(
    `Invalid log format "${raw}".`,
    "Use --log-format pretty or --log-format json.",
  );
}

export function parseLogLevel(raw: string): LogLevel {
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") return raw;
  throw new MiravoError(
    `Invalid log level "${raw}".`,
    "Use --log-level debug | info | warn | error.",
  );
}

export function setRuntimeLogContext(context: { factoryName?: string; processId?: string }): void {
  runtimeLogContext.factoryName = context.factoryName;
  runtimeLogContext.processId = context.processId;
}

export function clearRuntimeLogContext(): void {
  runtimeLogContext.factoryName = undefined;
  runtimeLogContext.processId = undefined;
}

/**
 * Set the global log level based on CLI flags.
 * Priority: --quiet > --log-level > --verbose > default (info).
 *
 * Consola levels: 0 = errors/fatals, 2 = warn, 3 = info, 4 = debug.
 */
export function configureLogger(opts: LoggerOptions): void {
  if (_locked) return;
  _logFormat = opts.logFormat ?? "pretty";
  applyLogReporter(_logFormat);
  _debugMode = opts.debug ?? _debugMode;
  _plainOutput = opts.plain ?? false;

  // NO_COLOR convention: disable colors when set to any non-empty value
  if (!_plainOutput && Bun.env["NO_COLOR"] !== undefined && Bun.env["NO_COLOR"] !== "") {
    _plainOutput = true;
  }

  let level: number;
  if (opts.quiet) {
    level = 0;
    _outputSuppressed = true;
  } else if (opts.logLevel) {
    level = LOG_LEVEL_MAP[opts.logLevel];
    _outputSuppressed = false;
  } else if (opts.verbose) {
    level = LOG_LEVEL_MAP.debug;
    _outputSuppressed = false;
  } else {
    level = LOG_LEVEL_MAP.info;
    _outputSuppressed = false;
  }
  for (const l of allLoggers) {
    l.level = level;
  }
}

/** Returns true when JSON log output is active. */
export function isJsonLogFormat(): boolean {
  return _logFormat === "json";
}

/**
 * Write informational output to stdout, respecting --quiet.
 * Use this for primary formatted output (tables, boxes, status renders).
 * Do NOT use for machine-readable output (--json, --raw) — those should
 * always go through `process.stdout.write()` or `console.log()` directly.
 */
export function writeOutput(...args: unknown[]): void {
  if (_outputSuppressed) return;
  writeStream(process.stdout, args, shouldStripForStream(process.stdout.isTTY));
}

export function writeStatus(...args: unknown[]): void {
  if (_outputSuppressed) return;
  writeStream(process.stderr, args, shouldStripForStream(process.stderr.isTTY));
}

/** Returns true when --quiet is active. */
export function isQuiet(): boolean {
  return _outputSuppressed;
}

/**
 * Lock logger configuration so subsequent `configureLogger()` calls are no-ops.
 * Used by test setup to prevent Commander's preAction hook from resetting levels.
 */
export function lockLogger(): void {
  _locked = true;
}

/** Unlock logger configuration. */
export function unlockLogger(): void {
  _locked = false;
}

let _noInput = false;

/** Record the global --no-input flag so prompt sites can refuse to prompt. */
export function setNoInput(enabled: boolean): void {
  _noInput = enabled;
}

/** Returns true when --no-input is active. */
export function isNoInput(): boolean {
  return _noInput;
}

/** Returns true when --plain is active. */
export function isPlain(): boolean {
  return _plainOutput || Bun.env["TERM"] === "dumb";
}

export function setDebugMode(enabled: boolean): void {
  _debugMode = enabled;
}

/** Returns true when --debug or MIRAVO_DEBUG=1 is active. */
export function isDebugMode(): boolean {
  return _debugMode;
}
