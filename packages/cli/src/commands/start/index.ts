import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ControlPlane, Engine, MiravoEvents } from "@miravo/core";
import { createControlPlane, resolveMiravoHome } from "@miravo/core";
import type { MQTTAdapter } from "@miravo/mqtt";
import type { AssetModel, MiravoTemplate, ProtocolName } from "@miravo/shared";
import { ConfigValidationError, MiravoError } from "@miravo/shared";
import { type Command, InvalidOptionArgumentError } from "commander";
import { colors } from "consola/utils";
import { startAdminServer } from "../../lib/admin-server.ts";
import { lazyPasswordHash, resolveAdminPassword, saveCredential } from "../../lib/auth-store.ts";
import { listCatalogModels, resolveCatalogModel } from "../../lib/catalog-models.ts";
import { handleCommandError, UsageError } from "../../lib/cli-errors.ts";
import type { MiravoCommand } from "../../lib/cli-help.ts";
import {
  assertNoLiveFactory,
  detachedRuntimeAdminUrl,
  removeDetachedRuntimeIfMatches,
  writeDetachedRuntime,
} from "../../lib/detached-runtime.ts";
import {
  openDetroitPresenter,
  type PresenterRuntime,
} from "../../lib/detroit-presenter/runtime.ts";
import { buildDesiredStateFromTemplate } from "../../lib/le/le-static-planner.ts";
import { buildLeExport } from "../../lib/le/le-template-exporter.ts";
import { resolveMiravoId } from "../../lib/miravo-id.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
  parseSimDuration,
  parseSpeed,
  parseTickMs,
} from "../../lib/parse.ts";
import { createSessionStore } from "../../lib/session-store.ts";
import { createShutdownController } from "../../lib/shutdown.ts";
import { acquireDetachedRuntimeLock, type StartupLock } from "../../lib/startup-lock.ts";
import { createCatalog, resolveTemplateIdentifier } from "../../lib/template-locator.ts";
import {
  adapterLogger,
  clearRuntimeLogContext,
  configLog,
  controlLog,
  engineLog,
  parseLogFormat,
  parseLogLevel,
  setRuntimeLogContext,
} from "../../logger.ts";
import {
  buildModbusDefaultConfig,
  buildModbusEndpoint,
  buildMQTTDefaultConfig,
  buildMQTTEndpoint,
  buildOPCUADefaultConfig,
  buildOPCUAEndpoint,
  buildS7DefaultConfig,
  buildS7Endpoint,
  parseMqttModeOption,
} from "./adapter-config.ts";
import { parseListenerPort as parsePort, startupAdapterConfig } from "./auto-ports.ts";
import { buildLeDtJsonFromSchema } from "./catalog-le-dt.ts";
import { buildModelSchemaFromYaml } from "./catalog-model-schema.ts";
import { buildTemplateDetail } from "./catalog-template-detail.ts";
import { detachAction } from "./daemon.ts";
import { DAEMON_PARENT_PID_ENV, watchDaemonParent } from "./daemon-parent-watch.ts";
import {
  printDryRunJson,
  printDryRunSummary,
  printEmptyDryRunSummary,
  printStartupBanner,
  resolveConsoleStatus,
} from "./display.ts";
import {
  createEmptyEngine,
  createFactoryEngine,
  loadAndValidateTemplate,
  loadBuiltinModelRoots,
  loadStartTemplates,
  resolveFactoryName,
} from "./engine-setup.ts";
import { startPeriodicSummary, subscribeToEvents } from "./events.ts";
import { guardPresenterStorage, orderTemplateGuard } from "./order-release.ts";
import { discardedNotice, restoredNotice } from "./persistence-notice.ts";
import { computeProtocolCoverage } from "./protocol-coverage.ts";
import { resolveDetachAdapterConfigs } from "./protocol-plans.ts";
import {
  READINESS_PATH_ENV,
  STARTUP_BUDGET_ENV,
  STARTUP_TIMEOUT_MS,
  startupError,
  waitForStartup,
  writeReadiness,
} from "./readiness.ts";
import { openSerialJournal } from "./serial-journal.ts";
import {
  buildSparkplugDefaultConfig,
  registerSparkplugAdapter,
  sparkplugEndpoint,
} from "./sparkplug.ts";
import {
  buildCatalogTemplates,
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "./template-loader.ts";
import { EMPTY_TEMPLATE_KEYWORD, resolveTemplatePath } from "./template-resolver.ts";
import type { MqttRunOverrides, RestoreSummary, StartOptions } from "./types.ts";

interface ShutdownTaskRegistrar {
  addTask(stage: "cleanup" | "finalize", name: string, run: () => void | Promise<void>): void;
}

export { resolveFactoryName } from "./engine-setup.ts";
export { incrementErrorContextCount, normalizeErrorContext } from "./events.ts";
export { resolveDetachAdapterConfigs, resolveProtocolBootPlans } from "./protocol-plans.ts";
export { buildBuiltinTemplateChoices } from "./template-resolver.ts";
export { isCompiledBunEntrypoint, resolveCompiledSiblingConsoleDir };

function isCompiledBunEntrypoint(mainPath: string): boolean {
  const normalized = mainPath.replace(/\\/g, "/");
  return (
    normalized.startsWith("/$bunfs/") ||
    normalized.startsWith("/~BUN/root/") ||
    /^[A-Za-z]:\/~BUN\/root\//.test(normalized)
  );
}

function resolveCompiledSiblingConsoleDir(execPath: string): string | undefined {
  const sibling = resolve(dirname(execPath), "console-dist");
  if (existsSync(resolve(sibling, "index.html"))) return sibling;
  return undefined;
}

function resolveConsoleDir(): string | undefined {
  // 1. Compiled standalone binary: Bun.main resolves to a virtual root.
  //    Look for console-dist/ packaged alongside the binary.
  if (isCompiledBunEntrypoint(Bun.main)) {
    const sibling = resolveCompiledSiblingConsoleDir(process.execPath);
    if (sibling) return sibling;
  }

  try {
    const resolved = import.meta.resolve("@miravo/console");
    const resolvedDir = new URL(".", resolved).pathname.replace(/\/$/, "");
    if (resolvedDir.endsWith("/dist")) return resolvedDir;
    return `${resolvedDir}/dist`;
  } catch {}

  const monorepo = resolve(import.meta.dir, "..", "..", "..", "..", "console", "dist");
  if (existsSync(`${monorepo}/index.html`)) return monorepo;

  const shipped = resolve(import.meta.dir, "..", "..", "..", "console-dist");
  if (existsSync(`${shipped}/index.html`)) return shipped;

  return undefined;
}

/**
 * Register the `miravo start` command with the root Commander program.
 * Resolves template, creates the engine, starts MQTT, and runs the factory loop.
 */
function asOptionArg<T>(parse: (value: string) => T): (value: string) => T {
  return (value) => {
    try {
      return parse(value);
    } catch (error) {
      throw new InvalidOptionArgumentError(error instanceof Error ? error.message : String(error));
    }
  };
}

export function registerStartCommand(program: MiravoCommand): void {
  program
    .command("start")
    .description("Start a factory")
    .option("-n, --name <name>", "Factory name [env: MIRAVO_NAME]")
    .option(
      "-t, --template <id|name|path,...>",
      `Templates, comma-separated, or "${EMPTY_TEMPLATE_KEYWORD}" [env: MIRAVO_TEMPLATE]`,
    )
    .option(
      "-s, --speed <multiplier>",
      "Time multiplier, above 0 up to 1000 [default: 1]",
      parseSpeed,
    )
    .option(
      "--run-for <duration>",
      "Pause after this simulated time, e.g. 90s, 15m, 8h, 7d",
      parseSimDuration,
    )
    .option(
      "--seed <number>",
      "Seed the random generator for a repeatable run",
      parseNonNegativeInt,
    )
    .option("--tick <ms>", "Tick interval in milliseconds, 10 or more [default: 1000]", parseTickMs)
    .option(
      "-p, --mqtt-port <number>",
      "MQTT broker port [default: 1883] [env: MIRAVO_MQTT_PORT]",
      parsePort,
    )
    .option("--mqtt-host <host>", "MQTT bind host [default: 127.0.0.1] [env: MIRAVO_MQTT_HOST]")
    .option("--mqtt-mode <mode>", "MQTT broker mode: embedded or external [env: MIRAVO_MQTT_MODE]")
    .option("--mqtt-url <url>", "External MQTT broker URL [env: MIRAVO_MQTT_URL]")
    .option("--mqtt-username <username>", "External MQTT username [env: MIRAVO_MQTT_USERNAME]")
    .option("--no-mqtt", "Disable MQTT broker")
    .option("--sparkplug", "Enable Sparkplug B Edge Node")
    .option("--no-sparkplug", "Disable Sparkplug B Edge Node")
    .option(
      "--sparkplug-port <number>",
      "Embedded Sparkplug broker port [default: 1884]",
      parsePort,
    )
    .option("--sparkplug-host <host>", "Embedded Sparkplug broker bind host [default: 127.0.0.1]")
    .option("--sparkplug-url <url>", "External Sparkplug MQTT broker URL")
    .option("--sparkplug-username <username>", "External Sparkplug broker username")
    .option("--sparkplug-group <id>", "Sparkplug Group ID [default: Miravo]")
    .option("--sparkplug-node <id>", "Sparkplug Edge Node ID [default: factory name]")
    .option("--sparkplug-primary-host <id>", "Optional Sparkplug Primary Host ID")
    .option("--opcua", "Enable OPC UA server")
    .option(
      "--opcua-port <number>",
      "OPC UA port [default: 4840] [env: MIRAVO_OPCUA_PORT]",
      parsePort,
    )
    .option("--opcua-host <host>", "OPC UA bind host [default: 127.0.0.1] [env: MIRAVO_OPCUA_HOST]")
    .option("--s7", "Enable classic Siemens S7 server")
    .option("--no-s7", "Disable classic Siemens S7 server")
    .option("--s7-port <number>", "S7 TCP port [default: 1102] [env: MIRAVO_S7_PORT]", parsePort)
    .option("--s7-host <host>", "S7 bind host [default: 127.0.0.1] [env: MIRAVO_S7_HOST]")
    .option("--modbus", "Enable Modbus TCP server adapter")
    .option(
      "--modbus-port <number>",
      "Modbus TCP port [default: 1502] [env: MIRAVO_MODBUS_PORT]",
      parsePort,
    )
    .option(
      "--modbus-host <host>",
      "Modbus bind host [default: 127.0.0.1] [env: MIRAVO_MODBUS_HOST]",
    )
    .option("--admin-host <host>", "Admin bind host [default: 127.0.0.1] [env: MIRAVO_ADMIN_HOST]")
    .option(
      "--admin-port <number>",
      "Admin port [default: 8080] [env: MIRAVO_ADMIN_PORT]",
      parsePort,
    )
    .option("-d, --detach", "Run in the background and return to the shell")
    .option("--dry-run", "Validate and print the summary without starting")
    .option("--json", "Print startup or dry-run results as JSON")
    .option("--auto-ports", "Allocate free local listener ports")
    .option("-v, --verbose", "Shorthand for --log-level debug")
    .option(
      "--log-level <level>",
      "Log level: debug, info, warn, or error",
      asOptionArg(parseLogLevel),
    )
    .option(
      "--log-format <format>",
      "Log format: pretty or json",
      asOptionArg(parseLogFormat),
      "pretty",
    )
    .option("--no-ui", "Disable the admin console")
    .option("--no-auth", "Disable admin authentication")
    .option("--fresh", "Delete the saved state and start fresh")
    .option(
      "--summary-interval <seconds>",
      "Seconds between summary lines [default: 5]",
      parsePositiveInt,
    )
    .examples([
      ["miravo start", "Start with an auto-detected template"],
      ["miravo start -t none", "Start with no assets"],
      ["miravo start -t water-treatment", "Start a specific template"],
      ["miravo start -t smart-factory,water-treatment", "Start with two templates"],
      ["miravo start -d", "Start in the background"],
      ["miravo start --no-input", "Start without prompting"],
      ["miravo start -s 10 --seed 42", "Run at 10x speed with a fixed seed"],
      ["miravo start -s 1000 --run-for 8h", "Pause after 8 simulated hours"],
      ["miravo start --no-mqtt --opcua", "Disable MQTT, enable OPC UA"],
      ["miravo start --dry-run", "Validate and print summary only"],
    ])
    .notes(
      [
        "Flags take precedence over environment variables.",
        "The MQTT password is read from MIRAVO_MQTT_PASSWORD.",
        "MQTT credentials are never saved: pass the broker URL, username and password on every restart.",
        "After --run-for the factory pauses; read its state, then run 'miravo stop'.",
      ].join("\n"),
    )
    .action(async (options: StartOptions, command: Command) => {
      const { input } = command.optsWithGlobals<{ input?: boolean }>();
      await startAction({ ...options, ...(input === false ? { input } : {}), command });
    });
}

/** Removes the MIRAVO_HOME factory pointer on graceful shutdown, only if it is still ours. */
export function registerDetachedRuntimeCleanup(
  shutdown: ShutdownTaskRegistrar,
  processId: string,
  pid = process.pid,
): void {
  shutdown.addTask("finalize", "detached runtime pointer", async () => {
    await removeDetachedRuntimeIfMatches({ pid, processId });
  });
}

async function startAction(options: StartOptions): Promise<void> {
  const startupBudget = Number(Bun.env[STARTUP_BUDGET_ENV] ?? STARTUP_TIMEOUT_MS);
  const startupDeadline =
    performance.now() +
    (Number.isFinite(startupBudget) && startupBudget > 0 ? startupBudget : STARTUP_TIMEOUT_MS);
  let runtimeLogContextSet = false;
  let shutdown: ReturnType<typeof createShutdownController> | null = null;
  let engine: Engine | undefined;
  let stopCliResources = async (): Promise<void> => {};
  let closeJournal: (() => void) | undefined;
  let startupLock: StartupLock | null = null;
  let stopParentWatch = (): void => {};
  let booted = false;
  const releaseStartup = async (): Promise<void> => {
    const lock = startupLock;
    startupLock = null;
    await lock?.release();
  };
  try {
    if (options.json && !options.dryRun && !options.detach) {
      throw new UsageError(
        "--json on start requires --detach or --dry-run",
        "Add --detach for a startup result, or --dry-run for a validation summary.",
      );
    }
    if (!options.dryRun && (!options.detach || Bun.env["MIRAVO_DAEMON_PROCESS_ID"])) {
      engineLog.start("Starting Miravo...");
    }

    const catalog = createCatalog();

    const templateOptionRaw = options.template ?? Bun.env["MIRAVO_TEMPLATE"];
    const templateParts: string[] = templateOptionRaw
      ? templateOptionRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const templateOption: string | undefined = templateParts[0];
    const extraTemplateIdentifiers: string[] = templateParts.slice(1);
    if (
      templateOption?.toLowerCase() === EMPTY_TEMPLATE_KEYWORD &&
      extraTemplateIdentifiers.length > 0
    ) {
      throw new MiravoError(
        `Template "${EMPTY_TEMPLATE_KEYWORD}" cannot be combined with additional templates.`,
        `Use --template ${EMPTY_TEMPLATE_KEYWORD} by itself for a stateless empty boot, or start with a real template list.`,
      );
    }
    const factoryNameEnv = Bun.env["MIRAVO_NAME"];
    const mqttEnabled = options.mqtt !== false; // --no-mqtt disables
    let opcuaEnabled = options.opcua === true;
    let modbusEnabled = options.modbus === true; // --modbus enables

    // Warn on ignored MQTT flags (MQTT status is known at CLI parse time)
    if (!mqttEnabled) {
      if (options.mqttPort !== undefined) {
        configLog.warn("--mqtt-port ignored because MQTT is disabled.");
      }
      if (options.mqttHost !== undefined) {
        configLog.warn("--mqtt-host ignored because MQTT is disabled.");
      }
      if (options.mqttMode !== undefined) {
        configLog.warn("--mqtt-mode ignored because MQTT is disabled.");
      }
    }
    // OPC UA / Modbus warnings are deferred to after template load (template.protocols may auto-enable)

    const adminHost = options.adminHost ?? Bun.env["MIRAVO_ADMIN_HOST"] ?? "127.0.0.1";
    const adminPortEnv = Bun.env["MIRAVO_ADMIN_PORT"];
    if (adminHost.trim().length === 0) {
      throw new ConfigValidationError({
        message: "Invalid admin server host: value is empty.",
        fix: "Set --admin-host / MIRAVO_ADMIN_HOST to a valid host (for example, 127.0.0.1 or 0.0.0.0).",
      });
    }

    // MQTT env overrides — only parsed when MQTT is enabled
    let portOption = options.mqttPort;
    let mqttOverrides: MqttRunOverrides = {};
    if (mqttEnabled) {
      const portEnv = Bun.env["MIRAVO_MQTT_PORT"];
      const mqttHost = options.mqttHost ?? Bun.env["MIRAVO_MQTT_HOST"];
      const mqttMode = parseMqttModeOption(options.mqttMode ?? Bun.env["MIRAVO_MQTT_MODE"]);
      const mqttUrl = options.mqttUrl ?? Bun.env["MIRAVO_MQTT_URL"];
      const mqttUsername = options.mqttUsername ?? Bun.env["MIRAVO_MQTT_USERNAME"];
      const mqttPassword = Bun.env["MIRAVO_MQTT_PASSWORD"];
      const drainBudgetEnv = Bun.env["MIRAVO_MQTT_DRAIN_BUDGET"];
      const batchSizeEnv = Bun.env["MIRAVO_MQTT_BATCH_SIZE"];
      const brokerConcurrencyEnv = Bun.env["MIRAVO_MQTT_BROKER_CONCURRENCY"];
      const drainBudget = drainBudgetEnv ? parsePositiveInt(drainBudgetEnv) : undefined;
      const batchSize = batchSizeEnv ? parsePositiveInt(batchSizeEnv) : undefined;
      const brokerConcurrency = brokerConcurrencyEnv
        ? parsePositiveInt(brokerConcurrencyEnv)
        : undefined;
      mqttOverrides = {
        ...(mqttMode !== undefined ? { mode: mqttMode } : {}),
        ...(mqttHost !== undefined && mqttHost.length > 0 ? { host: mqttHost } : {}),
        ...(mqttUrl !== undefined && mqttUrl.length > 0 ? { url: mqttUrl } : {}),
        ...(mqttUsername !== undefined && mqttUsername.length > 0
          ? { username: mqttUsername }
          : {}),
        ...(mqttPassword !== undefined && mqttPassword.length > 0
          ? { password: mqttPassword }
          : {}),
        ...(drainBudget !== undefined ? { drainBudget } : {}),
        ...(batchSize !== undefined ? { batchSize } : {}),
        ...(brokerConcurrency !== undefined ? { brokerConcurrency } : {}),
      };
      if (portOption === undefined && portEnv) {
        try {
          portOption = parsePort(portEnv);
        } catch {
          throw new ConfigValidationError({
            message: `Invalid MIRAVO_MQTT_PORT environment variable: "${portEnv}".`,
            fix: "Set MIRAVO_MQTT_PORT to a valid port number between 1 and 65535 (for example, 1883).",
          });
        }
      }
      if (mqttHost !== undefined && mqttHost.trim().length === 0) {
        throw new ConfigValidationError({
          message: "Invalid MQTT bind host: value is empty.",
          fix: "Set --mqtt-host / MIRAVO_MQTT_HOST to a valid host (for example, 127.0.0.1 or 0.0.0.0).",
        });
      }
    }

    // OPC UA env overrides — only parsed when OPC UA is enabled
    let opcuaPort: number | undefined = options.opcuaPort;
    let opcuaHost: string | undefined;
    let opcuaWriteBudget: number | undefined;
    if (opcuaEnabled) {
      const opcuaPortEnv = Bun.env["MIRAVO_OPCUA_PORT"];
      if (opcuaPort === undefined && opcuaPortEnv) {
        try {
          opcuaPort = parsePort(opcuaPortEnv);
        } catch {
          throw new ConfigValidationError({
            message: `Invalid MIRAVO_OPCUA_PORT environment variable: "${opcuaPortEnv}".`,
            fix: "Set MIRAVO_OPCUA_PORT to a valid port number between 1 and 65535 (for example, 4840).",
          });
        }
      }
      opcuaHost = options.opcuaHost ?? Bun.env["MIRAVO_OPCUA_HOST"] ?? undefined;
      if (opcuaHost !== undefined && opcuaHost.trim().length === 0) {
        throw new ConfigValidationError({
          message: "Invalid OPC UA bind host: value is empty.",
          fix: "Set --opcua-host / MIRAVO_OPCUA_HOST to a valid host (for example, 127.0.0.1 or 0.0.0.0).",
        });
      }
      const writeBudgetEnv = Bun.env["MIRAVO_OPCUA_WRITE_BUDGET"];
      if (writeBudgetEnv) {
        opcuaWriteBudget = parsePositiveInt(writeBudgetEnv);
      }
    }

    // Modbus env overrides — only parsed when Modbus is enabled
    let modbusPort: number | undefined = options.modbusPort;
    let modbusHost: string | undefined;
    if (modbusEnabled) {
      const modbusPortEnv = Bun.env["MIRAVO_MODBUS_PORT"];
      if (modbusPort === undefined && modbusPortEnv) {
        try {
          modbusPort = parsePort(modbusPortEnv);
        } catch {
          throw new ConfigValidationError({
            message: `Invalid MIRAVO_MODBUS_PORT environment variable: "${modbusPortEnv}".`,
            fix: "Set MIRAVO_MODBUS_PORT to a valid port number between 0 and 65535.",
          });
        }
      }
      modbusHost = options.modbusHost ?? Bun.env["MIRAVO_MODBUS_HOST"] ?? undefined;
      if (modbusHost !== undefined && modbusHost.trim().length === 0) {
        throw new ConfigValidationError({
          message: "Invalid Modbus TCP bind host: value is empty.",
          fix: "Set --modbus-host / MIRAVO_MODBUS_HOST to a valid host (for example, 0.0.0.0 or 127.0.0.1).",
        });
      }
    }

    let adminPort = options.adminPort;
    if (adminPort === undefined && adminPortEnv) {
      try {
        adminPort = parsePort(adminPortEnv);
      } catch {
        throw new ConfigValidationError({
          message: `Invalid MIRAVO_ADMIN_PORT environment variable: "${adminPortEnv}".`,
          fix: "Set MIRAVO_ADMIN_PORT to a valid port number between 1 and 65535 (for example, 8080).",
        });
      }
    }
    adminPort ??= options.autoPorts ? 0 : 8080;
    const consoleDir = options.ui === false ? undefined : resolveConsoleDir();
    const consoleStatus = (adminUrl: string) =>
      resolveConsoleStatus(options.ui !== false, consoleDir, adminUrl);

    const templatePath = await resolveTemplatePath(templateOption, catalog, {
      interactive: shouldPromptForTemplate(options),
    });
    configLog.debug(`Resolved template: ${templatePath ?? "none"}`);
    const extraTemplatePaths = await Promise.all(
      extraTemplateIdentifiers.map((id) => resolveTemplateIdentifier(id, catalog)),
    );

    let template: MiravoTemplate | undefined;
    let models: Map<string, AssetModel>;
    let seed: number;
    let seedExplicit: boolean;
    let builtinModelRoots: readonly string[];
    if (templatePath !== undefined) {
      ({ template, models, seed, seedExplicit, builtinModelRoots } = await loadAndValidateTemplate(
        templatePath,
        options,
        catalog,
      ));
    } else {
      template = undefined;
      models = new Map<string, AssetModel>();
      seed = options.seed ?? Date.now();
      seedExplicit = options.seed !== undefined;
      builtinModelRoots = await loadBuiltinModelRoots(catalog);
    }

    const journalPath = Bun.env["MIRAVO_SERIAL_JOURNAL"];
    const releasePath = Bun.env["MIRAVO_ORDER_RELEASE"];
    const guard = orderTemplateGuard(releasePath, journalPath);
    guard?.(template, extraTemplatePaths.length);

    if (template?.protocols) {
      if (template.protocols.opcua !== undefined && options.opcua === undefined) {
        opcuaEnabled = true;
        const opcuaPortEnv = Bun.env["MIRAVO_OPCUA_PORT"];
        if (opcuaPort === undefined && opcuaPortEnv) {
          try {
            opcuaPort = parsePort(opcuaPortEnv);
          } catch {
            throw new ConfigValidationError({
              message: `Invalid MIRAVO_OPCUA_PORT environment variable: "${opcuaPortEnv}".`,
              fix: "Set MIRAVO_OPCUA_PORT to a valid port number between 1 and 65535 (for example, 4840).",
            });
          }
        }
        opcuaHost = opcuaHost ?? options.opcuaHost ?? Bun.env["MIRAVO_OPCUA_HOST"] ?? undefined;
        const writeBudgetEnv = Bun.env["MIRAVO_OPCUA_WRITE_BUDGET"];
        if (writeBudgetEnv && opcuaWriteBudget === undefined) {
          opcuaWriteBudget = parsePositiveInt(writeBudgetEnv);
        }
      }
      if (template.protocols.modbus !== undefined && options.modbus === undefined) {
        modbusEnabled = true;
        const modbusPortEnv = Bun.env["MIRAVO_MODBUS_PORT"];
        if (modbusPort === undefined && modbusPortEnv) {
          try {
            modbusPort = parsePort(modbusPortEnv);
          } catch {
            throw new ConfigValidationError({
              message: `Invalid MIRAVO_MODBUS_PORT environment variable: "${modbusPortEnv}".`,
              fix: "Set MIRAVO_MODBUS_PORT to a valid port number between 0 and 65535.",
            });
          }
        }
        modbusHost = modbusHost ?? options.modbusHost ?? Bun.env["MIRAVO_MODBUS_HOST"] ?? undefined;
      }
      // MQTT is already enabled by default; template.protocols.mqtt only affects config (port/host)
    }

    // Deferred warnings for OPC UA / Modbus flags (now that template auto-enable has run)
    if (!opcuaEnabled) {
      if (options.opcuaPort !== undefined) {
        configLog.warn(
          "--opcua-port ignored because OPC UA is not enabled. Add `--opcua` or a `protocols.opcua` block to enable it.",
        );
      }
      if (options.opcuaHost !== undefined) {
        configLog.warn(
          "--opcua-host ignored because OPC UA is not enabled. Add `--opcua` or a `protocols.opcua` block to enable it.",
        );
      }
    }
    if (!modbusEnabled) {
      if (options.modbusPort !== undefined) {
        configLog.warn(
          "--modbus-port ignored because Modbus is not enabled. Add `--modbus` or a `protocols.modbus` block to enable it.",
        );
      }
      if (options.modbusHost !== undefined) {
        configLog.warn(
          "--modbus-host ignored because Modbus is not enabled. Add `--modbus` or a `protocols.modbus` block to enable it.",
        );
      }
    }

    const factoryName = await resolveFactoryName({
      home: resolveMiravoHome(),
      persist: !options.dryRun,
      ...(options.name !== undefined ? { cliName: options.name } : {}),
      ...(factoryNameEnv !== undefined ? { envName: factoryNameEnv } : {}),
    });
    configLog.debug(`Loaded ${models.size} models, seed=${seed} (explicit=${seedExplicit})`);

    const sparkplugEnabled =
      options.sparkplug === true ||
      (options.sparkplug === undefined && template?.protocols?.sparkplug !== undefined);
    const sparkplugDefaultConfig = buildSparkplugDefaultConfig(template, options, factoryName);
    const s7Enabled =
      options.s7 === true || (options.s7 === undefined && template?.protocols?.s7 !== undefined);
    let s7Port = options.s7Port;
    let s7Host = options.s7Host;
    if (s7Enabled) {
      if (s7Port === undefined && Bun.env["MIRAVO_S7_PORT"])
        s7Port = parsePort(Bun.env["MIRAVO_S7_PORT"] as string);
      s7Host ??= Bun.env["MIRAVO_S7_HOST"];
      if (s7Host !== undefined && s7Host.trim().length === 0)
        throw new ConfigValidationError({
          message: "S7 bind host is empty.",
          fix: "Set --s7-host or MIRAVO_S7_HOST to 127.0.0.1 or another valid bind host.",
        });
    }
    const enabledProtocols: ProtocolName[] = [
      ...(s7Enabled ? (["s7"] as const) : []),
      ...(mqttEnabled ? (["mqtt"] as const) : []),
      ...(opcuaEnabled ? (["opcua"] as const) : []),
      ...(modbusEnabled ? (["modbus"] as const) : []),
      ...(sparkplugEnabled ? (["sparkplug"] as const) : []),
    ];

    if (options.dryRun) {
      // Preflight: a broken install without the OPC UA standard nodeset only fails at boot otherwise.
      if (opcuaEnabled) {
        const { resolveBundledStandardNodesetPath } = await import(
          "@miravo/opcua/standard-nodeset"
        );
        resolveBundledStandardNodesetPath(process.execPath);
      }
      if (options.json) {
        printDryRunJson(
          factoryName,
          seed,
          seedExplicit,
          enabledProtocols,
          consoleStatus(detachedRuntimeAdminUrl({ adminHost, adminPort })).url,
          templatePath !== undefined && template !== undefined
            ? { template, models, templatePath }
            : undefined,
        );
      } else if (templatePath !== undefined && template !== undefined) {
        printDryRunSummary(template, models, seed, seedExplicit, templatePath, enabledProtocols);
      } else {
        printEmptyDryRunSummary(factoryName, seed, seedExplicit);
      }
      return;
    }

    if (options.detach) {
      const detachAdapterConfigs = resolveDetachAdapterConfigs({
        template,
        factoryName: factoryName,
        mqtt: {
          enabled: mqttEnabled,
          portOverride: portOption,
          overrides: mqttOverrides,
        },
        opcua: {
          enabled: opcuaEnabled,
          portOverride: opcuaPort,
          hostOverride: opcuaHost,
          writeBudgetOverride: opcuaWriteBudget,
        },
        modbus: {
          enabled: modbusEnabled,
          portOverride: modbusPort,
          hostOverride: modbusHost,
        },
      });

      await detachAction({
        ...(options.json !== undefined ? { json: options.json } : {}),
        factoryName: factoryName,
        ...(templatePath !== undefined ? { templatePath } : {}),
        seed,
        seedExplicit,
        adminHost,
        adminPort,
        mqttPort: detachAdapterConfigs.mqtt.port,
        mqttHost: detachAdapterConfigs.mqtt.host,
        mqttEmbedded: detachAdapterConfigs.mqtt.embedded,
        mqttEnabled,
        ...(sparkplugEnabled
          ? { sparkplugEndpoint: sparkplugEndpoint(sparkplugDefaultConfig) }
          : {}),
        opcuaPort: detachAdapterConfigs.opcua.port,
        opcuaHost: detachAdapterConfigs.opcua.host,
        opcuaEnabled,
        modbusPort: detachAdapterConfigs.modbus.port,
        modbusHost: detachAdapterConfigs.modbus.host,
        modbusEnabled,
        ...(template !== undefined
          ? { coverage: computeProtocolCoverage(template, enabledProtocols) }
          : {}),
        console: consoleStatus(detachedRuntimeAdminUrl({ adminHost, adminPort })),
      });
      return;
    }

    const daemonProcessId = Bun.env["MIRAVO_DAEMON_PROCESS_ID"];
    if (!daemonProcessId) {
      startupLock = await acquireDetachedRuntimeLock();
      await assertNoLiveFactory();
    }

    const processId = daemonProcessId ?? crypto.randomUUID();
    setRuntimeLogContext({ factoryName: factoryName, processId });
    runtimeLogContextSet = true;

    shutdown = createShutdownController({
      seed,
      seedExplicit,
    });
    const shutdownRequested = shutdown.waitForShutdownRequest();
    shutdown.addTask("finalize", "runtime log context", () => {
      if (runtimeLogContextSet) {
        clearRuntimeLogContext();
        runtimeLogContextSet = false;
      }
    });
    registerDetachedRuntimeCleanup(shutdown, processId, process.pid);

    const parentPid = Number.parseInt(Bun.env[DAEMON_PARENT_PID_ENV] ?? "", 10);
    if (daemonProcessId && Number.isInteger(parentPid)) {
      stopParentWatch = watchDaemonParent({
        parentPid,
        processId,
        onParentLost: () => {
          engineLog.error(
            `parent 'miravo start -d' (PID ${parentPid}) exited before recording this factory; shutting down`,
          );
          process.exitCode = 1;
          if (booted) {
            shutdown?.requestShutdown("detached parent exited");
            return;
          }
          stopParentWatch();
          void releaseStartup()
            .catch(() => {})
            .finally(() => process.exit(1));
        },
      });
      shutdown.addTask("finalize", "detached parent watch", stopParentWatch);
    }

    engine =
      templatePath !== undefined && template !== undefined
        ? createFactoryEngine(
            template,
            seed,
            options,
            templatePath,
            factoryName,
            builtinModelRoots,
            catalog,
          )
        : createEmptyEngine(seed, options, factoryName, builtinModelRoots, catalog);
    shutdown.setEngine(engine);

    const runtimeTemplateBundleMap = await buildRuntimeTemplateBundleMap(catalog, {
      onInvalidTemplateBundle: (message) => {
        configLog.warn(message);
      },
    });
    engine.setTemplateLoader(createRuntimeTemplateLoader(runtimeTemplateBundleMap, guard));

    await loadStartTemplates(engine, [
      ...(templatePath !== undefined ? [templatePath] : []),
      ...extraTemplatePaths,
    ]);

    let presenter: PresenterRuntime;
    let controlPlane: ControlPlane | null = null;
    let adminServer: { endpoint: string; stop: () => Promise<void> } | null = null;
    let lastTickProgressAt = performance.now();
    let tickProgressSubscribed = false;
    const onTickProgress = (): void => {
      lastTickProgressAt = performance.now();
    };
    let unsubscribeEvents = (): void => {};
    let unsubscribeAdapterLogging = (): void => {};
    let summaryTimer: ReturnType<typeof setInterval> | null = null;

    stopCliResources = async (): Promise<void> => {
      presenter?.close();
      controlPlane?.stop();
      await adminServer?.stop();
      if (summaryTimer !== null) {
        clearInterval(summaryTimer);
        summaryTimer = null;
      }
      if (tickProgressSubscribed && engine) {
        engine.bus.off("tick:complete", onTickProgress);
        tickProgressSubscribed = false;
      }
      unsubscribeEvents();
      unsubscribeAdapterLogging();
    };

    shutdown.addTask("cleanup", "CLI resources", stopCliResources);

    // Step 5: Register adapter factories and enable active adapters
    // Track the last created MQTT adapter via closure (needed for control plane transport)
    let lastCreatedMqttAdapter: MQTTAdapter | null = null;
    const eng = engine;

    const mqttDefaultConfig = buildMQTTDefaultConfig(
      template,
      portOption,
      mqttOverrides,
      factoryName,
    );
    eng.registerAvailableAdapter(
      "mqtt",
      async (config) => {
        config = booted ? config : startupAdapterConfig(options, "mqtt", config);
        const { MQTTAdapter } = await import("@miravo/mqtt");
        const adapter = new MQTTAdapter(eng.bus);
        await adapter.start(config);
        lastCreatedMqttAdapter = adapter;
        return {
          adapter,
          endpoint: buildMQTTEndpoint(config, adapter.port),
          boundPort: adapter.port,
        };
      },
      mqttDefaultConfig,
    );

    const opcuaDefaultConfig = buildOPCUADefaultConfig(
      template,
      opcuaPort,
      opcuaHost,
      factoryName,
      opcuaWriteBudget,
    );
    eng.registerAvailableAdapter(
      "opcua",
      async (config) => {
        config = booted ? config : startupAdapterConfig(options, "opcua", config);
        const { OPCUAAdapter } = await import("@miravo/opcua");
        const adapter = new OPCUAAdapter(eng.bus, eng);
        await adapter.start(config);
        return {
          adapter,
          endpoint: buildOPCUAEndpoint(config, adapter.port, adapter.endpointUrl),
          boundPort: adapter.port,
        };
      },
      opcuaDefaultConfig,
    );

    const modbusDefaultConfig = buildModbusDefaultConfig(template, modbusPort, modbusHost);
    eng.registerAvailableAdapter(
      "modbus",
      async (config) => {
        config = booted ? config : startupAdapterConfig(options, "modbus", config);
        const { ModbusAdapter } = await import("@miravo/modbus");
        const adapter = new ModbusAdapter(eng.bus, eng);
        await adapter.start(config);
        return {
          adapter,
          endpoint: buildModbusEndpoint(config, adapter.port),
          boundPort: adapter.port,
        };
      },
      modbusDefaultConfig,
    );

    eng.registerAvailableAdapter(
      "s7",
      async (config) => {
        config = booted ? config : startupAdapterConfig(options, "s7", config);
        const { S7Adapter } = await import("@miravo/s7");
        const adapter = new S7Adapter(eng.bus, eng);
        await adapter.start(config, booted ? undefined : { deadlineMs: startupDeadline });
        return {
          adapter,
          endpoint: buildS7Endpoint(config, adapter.port),
          boundPort: adapter.port,
        };
      },
      buildS7DefaultConfig(template, s7Port, s7Host, factoryName),
    );

    registerSparkplugAdapter(eng, sparkplugDefaultConfig, (config) =>
      booted ? config : startupAdapterConfig(options, "sparkplug", config),
    );

    // Step 5b: Wire control plane (dynamically follows MQTT adapter lifecycle)
    function wireControlPlane(): void {
      if (controlPlane) {
        controlPlane.stop();
        controlPlane = null;
      }
      const mqttAdapter = lastCreatedMqttAdapter as MQTTAdapter | null;
      if (!mqttAdapter) return;
      const transport = mqttAdapter.getControlTransport();
      if (!transport) return;
      controlPlane = createControlPlane({
        factoryName: factoryName,
        engine: eng,
        transport,
        bus: eng.bus,
      });
      controlPlane.start();
      controlLog.info(`active on $miravo/${factoryName}/* topics`);
    }

    // Wire now if MQTT was enabled at boot
    wireControlPlane();

    // Re-wire control plane on runtime MQTT enable/disable.
    // Logging is intentionally absent here — startup adapter events would duplicate the banner.
    // Terminal logging for adapter state changes is registered after the banner (below).
    eng.bus.on("adapter:enabled", (evt) => {
      if (evt.name === "mqtt") wireControlPlane();
    });
    eng.bus.on("adapter:disabled", (evt) => {
      if (evt.name === "mqtt") {
        controlPlane?.stop();
        controlPlane = null;
        lastCreatedMqttAdapter = null;
      }
    });

    if (journalPath) {
      closeJournal = openSerialJournal(
        journalPath,
        eng.bus,
        (error) => {
          eng.scheduler.pause();
          engineLog.error(error.message);
          process.exitCode = 4;
          if (!shutdown?.isShuttingDown()) shutdown?.requestShutdown("serial journal failure");
        },
        releasePath,
      );
      shutdown.addTask("finalize", "serial journal", closeJournal);
    }
    const errorContextCounts = new Map<string, number>();
    unsubscribeEvents = subscribeToEvents(eng, errorContextCounts, options.runFor);
    shutdown.setErrorContextCounts(errorContextCounts);
    const summaryInterval = options.summaryInterval ?? 5;
    summaryTimer = startPeriodicSummary(eng, summaryInterval);

    eng.bus.on("tick:complete", onTickProgress);
    tickProgressSubscribed = true;

    let restoredState: RestoreSummary | null = null;
    const discardedTemplates: string[] = [];
    const onRestored = (event: RestoreSummary): void => {
      restoredState = event;
    };
    const onTemplateStateDiscarded = (event: Parameters<typeof discardedNotice>[0]): void => {
      discardedTemplates.push(discardedNotice(event));
    };
    const anonymousMode = options.auth === false || Bun.env["MIRAVO_ANONYMOUS_LOGIN"] === "true";
    let detroitRun: string | undefined;
    const onSerialRun = ({ flow, runId }: MiravoEvents["flow:run"]) => {
      if (flow === "detroit") detroitRun = runId;
    };
    if (closeJournal && !anonymousMode && Bun.env["MIRAVO_DETROIT_PRESENTER"] === "true")
      eng.bus.on("flow:run", onSerialRun);
    eng.bus.on("engine:restored", onRestored);
    eng.bus.on("engine:template-state-discarded", onTemplateStateDiscarded);
    try {
      await eng.start();
    } finally {
      eng.bus.off("flow:run", onSerialRun);
      eng.bus.off("engine:restored", onRestored);
      eng.bus.off("engine:template-state-discarded", onTemplateStateDiscarded);
    }
    if (detroitRun && journalPath) {
      const audit = resolve(resolveMiravoHome(), "detroit-presenter.sqlite");
      try {
        guardPresenterStorage(audit, journalPath, releasePath);
        presenter = openDetroitPresenter(eng, detroitRun, () => lastCreatedMqttAdapter, audit);
      } catch (error) {
        controlLog.error(
          `Presenter disabled. Check audit storage at ${audit} and restart Miravo.`,
          error,
        );
      }
    }
    try {
      const resolved = await resolveAdminPassword();
      let currentHash = resolved.passwordHash;
      let isDefault = resolved.isDefault;
      const envPasswordActive = resolved.source === "env";
      const envPassword = Bun.env["MIRAVO_ADMIN_PASSWORD"];
      const sessionStore = createSessionStore();

      if (anonymousMode) {
        controlLog.warn(
          "Authentication disabled — all requests are unauthenticated. Do not expose this server publicly.",
        );
        if ((Bun.env["MIRAVO_ADMIN_PASSWORD"] ?? "").trim().length > 0) {
          controlLog.warn(
            "MIRAVO_ADMIN_PASSWORD is set but ignored because authentication is disabled.",
          );
        }
      }

      if (envPasswordActive && envPassword === "admin" && !anonymousMode) {
        controlLog.warn(
          "MIRAVO_ADMIN_PASSWORD is set to the default admin password (admin/admin). Change it before exposing this server.",
        );
      } else if (isDefault && !anonymousMode) {
        controlLog.warn("Using default admin password (admin/admin). Change it at first login.");
      }

      adminServer = startAdminServer({
        engine: eng,
        presenter,
        eventLog: eng.eventLog,
        network: {
          host: adminHost,
          port: adminPort,
          tickIntervalMs: eng.getState().config.tickIntervalMs,
        },
        protocols: {
          getLastTickProgressAt: () => lastTickProgressAt,
        },
        ws: {
          bus: eng.bus,
        },
        auth: {
          verifyPassword: async (pw) => Bun.password.verify(pw, await currentHash()),
          get isDefaultPassword() {
            return isDefault;
          },
          sessionStore,
          changePassword: async (oldPw, newPw) => {
            if (envPasswordActive) {
              throw new MiravoError(
                "MIRAVO_ADMIN_PASSWORD controls the admin password. Update the environment variable and restart Miravo.",
                "Update MIRAVO_ADMIN_PASSWORD and restart Miravo.",
                "AUTH_ENV_PASSWORD",
              );
            }
            const valid = await Bun.password.verify(oldPw, await currentHash());
            if (!valid) throw new Error("Invalid old password.");
            await saveCredential(newPw);
            currentHash = lazyPasswordHash(newPw);
            isDefault = false;
          },
          anonymousMode,
        },
        consoleDir,
        getCatalog: () => buildCatalogTemplates(catalog),
        getContentCatalog: () => catalog,
        getCatalogModels: async () => {
          const models = await listCatalogModels(catalog);
          return models.map((m) => ({
            name: m.name,
            description: m.description ?? null,
            memberCount: m.memberCount,
            methodCount: m.methodCount,
            faultCount: m.faultCount,
            hasLifecycle: m.hasLifecycle,
            lifecycleStageCount: m.lifecycleStageCount,
            source: m.source,
          }));
        },
        getCatalogModelSchema: async (name) => {
          let path: string;
          try {
            ({ path } = await resolveCatalogModel(catalog, name));
          } catch {
            return null;
          }
          return await buildModelSchemaFromYaml(path);
        },
        getModelYaml: async (name) => {
          let path: string;
          try {
            ({ path } = await resolveCatalogModel(catalog, name));
          } catch {
            return null;
          }
          return await Bun.file(path).text();
        },
        getLeDtJson: async (name) => {
          let path: string;
          try {
            ({ path } = await resolveCatalogModel(catalog, name));
          } catch {
            return null;
          }
          const schema = await buildModelSchemaFromYaml(path);
          return buildLeDtJsonFromSchema(schema);
        },
        getLeExport: async (id, { host, protocol, exposedPorts }) => {
          const base = (await buildCatalogTemplates(catalog)).find((t) => t.id === id);
          if (!base) return null;
          const path = (await catalog.resolveTemplateBundle(id)).entryPath;
          const { templateId, desired } = await buildDesiredStateFromTemplate({
            templatePath: path,
            templateId: id,
            catalog,
            sourceHostname: host,
            protocol,
            exposedPorts,
          });
          return buildLeExport(desired, templateId, await resolveMiravoId());
        },
        getTemplateDetail: async (id) => {
          const base = (await buildCatalogTemplates(catalog)).find((t) => t.id === id);
          if (!base) return null;
          const path = (await catalog.resolveTemplateBundle(id)).entryPath;
          return await buildTemplateDetail(path, base);
        },
        getTemplateYaml: async (id) => {
          let path: string;
          try {
            path = (await catalog.resolveTemplateBundle(id)).entryPath;
          } catch {
            return null;
          }
          return await Bun.file(path).text();
        },
        factoryName: factoryName,
        processId,
        requestShutdown: (reason) => shutdown?.requestShutdown(reason),
      });
      controlLog.info(`admin server ready · endpoint: ${colors.cyan(adminServer.endpoint)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new MiravoError(
        `Admin server failed to start on ${adminHost}:${adminPort}: ${message}`,
        "Set --admin-port / MIRAVO_ADMIN_PORT to a free port, or change --admin-host.",
      );
    }

    await waitForStartup(eng, startupDeadline);
    adminPort = Number(/:(\d+)$/.exec(adminServer.endpoint)?.[1]);
    adminServer.endpoint = detachedRuntimeAdminUrl({ adminHost, adminPort });
    const readinessPath = Bun.env[READINESS_PATH_ENV];
    if (daemonProcessId && readinessPath) {
      await writeReadiness(readinessPath, {
        schemaVersion: 1,
        status: "ready",
        processId,
        pid: process.pid,
        adminUrl: adminServer.endpoint,
        protocols: Object.fromEntries(
          eng
            .getAvailableAdapters()
            .filter((adapter) => adapter.enabled && adapter.endpoint)
            .map((adapter) => [adapter.name, adapter.endpoint as string]),
        ),
        console: consoleStatus(adminServer.endpoint),
        templateIds: eng.getLoadedTemplates().map((loaded) => loaded.templateId),
        seed: eng.getState().config.seed,
        speed: eng.getTimeMultiplier(),
      });
    }

    if (!daemonProcessId) {
      await startupLock?.assertHeld();
      await writeDetachedRuntime({
        pid: process.pid,
        adminPort,
        adminHost,
        processId,
        startedAt: new Date().toISOString(),
        name: factoryName,
        ...(templatePath !== undefined ? { templatePath: resolve(templatePath) } : {}),
      });
      await releaseStartup();
    }

    const availableAdapters = eng.getAvailableAdapters();
    const mqttEndpoint =
      availableAdapters.find((a) => a.name === "mqtt" && a.enabled)?.endpoint ?? null;
    const opcuaEndpoint =
      availableAdapters.find((a) => a.name === "opcua" && a.enabled)?.endpoint ?? null;
    const modbusEndpoint =
      availableAdapters.find((a) => a.name === "modbus" && a.enabled)?.endpoint ?? null;
    printStartupBanner(
      templatePath ?? "",
      eng,
      seed,
      seedExplicit,
      mqttEndpoint,
      opcuaEndpoint,
      modbusEndpoint,
      factoryName,
      adminServer.endpoint,
      template !== undefined ? computeProtocolCoverage(template, enabledProtocols) : {},
      consoleStatus(adminServer.endpoint),
    );

    const onAdapterEnabled = (evt: { name: string; endpoint: string }): void => {
      adapterLogger(evt.name).info(`enabled · ${colors.cyan(evt.endpoint)}`);
    };
    const onAdapterDisabled = (evt: { name: string }): void => {
      adapterLogger(evt.name).info("disabled");
      if (evt.name === "mqtt") controlLog.info("control plane stopped");
    };
    eng.bus.on("adapter:enabled", onAdapterEnabled);
    eng.bus.on("adapter:disabled", onAdapterDisabled);
    unsubscribeAdapterLogging = (): void => {
      eng.bus.off("adapter:enabled", onAdapterEnabled);
      eng.bus.off("adapter:disabled", onAdapterDisabled);
    };

    const restoreSummary = restoredState as RestoreSummary | null;
    if (restoreSummary !== null) {
      engineLog.info(restoredNotice(restoreSummary));
    } else if (options.fresh) {
      engineLog.info("starting fresh (--fresh)");
    }
    for (const notice of discardedTemplates) engineLog.info(notice);

    shutdown.markRunning();
    engineLog.success("Factory started.");
    booted = true;
    await shutdownRequested;
    await shutdown.runShutdown();
    shutdown.teardown();
  } catch (error) {
    const readinessPath = Bun.env[READINESS_PATH_ENV];
    const daemonId = Bun.env["MIRAVO_DAEMON_PROCESS_ID"];
    if (daemonId && readinessPath) {
      await writeReadiness(readinessPath, {
        schemaVersion: 1,
        status: "error",
        processId: daemonId,
        pid: process.pid,
        adminUrl: null,
        protocols: {},
        console: { url: null, warning: null },
        templateIds: [],
        seed: options.seed ?? 0,
        speed: options.speed ?? 1,
        error: startupError(error),
      }).catch(() => {});
    }
    stopParentWatch();
    await releaseStartup().catch(() => {});
    if (shutdown?.isShuttingDown()) {
      await shutdown.runShutdown();
      shutdown.teardown();
      return;
    }
    shutdown?.teardown();
    await stopCliResources();
    try {
      await engine?.stop("boot error");
    } catch {
    } finally {
      closeJournal?.();
    }
    if (runtimeLogContextSet) {
      clearRuntimeLogContext();
      runtimeLogContextSet = false;
    }
    if (options.json && !options.dryRun) {
      try {
        handleCommandError(error);
      } catch {
        process.exitCode = 4;
      }
      process.stdout.write(
        `${JSON.stringify({ schemaVersion: 1, status: "error", error: { ...startupError(error), exitCode: process.exitCode } })}\n`,
      );
    } else {
      handleCommandError(error);
    }
  }
}

export function shouldPromptForTemplate(
  options: Pick<StartOptions, "dryRun" | "detach" | "input">,
): boolean {
  return !options.dryRun && !options.detach && options.input !== false;
}
