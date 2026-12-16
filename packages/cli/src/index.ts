#!/usr/bin/env bun
import { MIRAVO_VERSION } from "@miravo/shared";
import { registerAdapterCommand } from "./commands/adapter.ts";
import { registerCallCommand } from "./commands/call.ts";
import { registerCompletionCommand } from "./commands/completion.ts";
import { registerInitCommand } from "./commands/init.ts";
import { registerInjectCommand } from "./commands/inject.ts";
import { registerLeCommand } from "./commands/le/index.ts";
import { registerLintCommand } from "./commands/lint.ts";
import { registerLoadCommand } from "./commands/load.ts";
import { registerLogsCommand } from "./commands/logs.ts";
import { registerModelsCommand } from "./commands/models.ts";
import { registerPauseCommand, registerResumeCommand } from "./commands/pause.ts";
import { registerProbeCommand } from "./commands/probe.ts";
import { registerRemoveCommand } from "./commands/remove.ts";
import { registerResetCommand } from "./commands/reset.ts";
import { registerSetCommand } from "./commands/set.ts";
import { registerSkillCommand } from "./commands/skill.ts";
import { registerSpawnCommand } from "./commands/spawn.ts";
import { registerSpeedCommand } from "./commands/speed.ts";
import { registerStartCommand } from "./commands/start/index.ts";
import { registerStatusCommand } from "./commands/status.ts";
import { registerStopCommand } from "./commands/stop.ts";
import { registerTemplatesCommand } from "./commands/templates.ts";
import { registerUnloadCommand } from "./commands/unload.ts";
import { registerUpgradeCommand } from "./commands/upgrade.ts";
import { registerValidateCommand } from "./commands/validate.ts";
import { registerWriteCommand } from "./commands/write.ts";
import { handleFatalCliError } from "./lib/cli-errors.ts";
import { MiravoCommand } from "./lib/cli-help.ts";
import { OPCUA_WORKER_ARG } from "./lib/probe/opcua-messages.ts";
import {
  buildUpdateCheckContext,
  maybeHandleBackgroundUpdateCheck,
  maybeNotifyAboutUpdate,
} from "./lib/update-check.ts";
import { configureLogger, setDebugMode, setNoInput } from "./logger.ts";

/**
 * Create and configure the root Commander.js program.
 * Exported for testing — tests call createProgram() without triggering parse().
 */
export function createProgram(): MiravoCommand {
  const program = new MiravoCommand();

  program
    .name("miravo")
    .description(
      "Miravo - open-source factory simulator, live over OPC UA, Modbus TCP, S7, MQTT and Sparkplug B",
    )
    .version(MIRAVO_VERSION, "-V, --version", "Print version")
    .helpOption("-h, --help", "Show help")
    .showSuggestionAfterError()
    .option("--debug", "Print stack traces for unexpected errors")
    .option("-q, --quiet", "Suppress non-essential output")
    .option("--plain", "No color or decoration (also: NO_COLOR)")
    .option("--no-input", "Never prompt; fail with the missing input named")
    .examples([
      ["miravo start -t smart-factory -d", "Start a factory in the background"],
      ["miravo status", "Check health and assets"],
      ["miravo inject pump-001 cavitation", "Trigger a fault"],
      ["miravo stop", "Stop the factory"],
    ])
    .hook("preAction", (_thisCommand, actionCommand) => {
      const rootOpts = program.opts<{ debug?: boolean; quiet?: boolean; plain?: boolean }>();
      const cmdOpts = actionCommand.opts<{
        debug?: boolean;
        verbose?: boolean;
        quiet?: boolean;
        plain?: boolean;
        logLevel?: "debug" | "info" | "warn" | "error";
        logFormat?: "pretty" | "json";
      }>();
      setNoInput(program.opts<{ input?: boolean }>().input === false);
      configureLogger({
        debug: rootOpts.debug ?? cmdOpts.debug,
        verbose: cmdOpts.verbose,
        quiet: rootOpts.quiet ?? cmdOpts.quiet,
        plain: rootOpts.plain ?? cmdOpts.plain,
        logLevel: cmdOpts.logLevel,
        logFormat: cmdOpts.logFormat,
      });
    })
    .hook("preAction", async (_thisCommand, actionCommand) => {
      await maybeNotifyAboutUpdate(buildUpdateCheckContext(program, actionCommand));
    });

  program.commandsGroup("Run:");
  registerStartCommand(program);
  registerStopCommand(program);
  registerStatusCommand(program);
  registerLogsCommand(program);

  program.commandsGroup("Operate a running factory:");
  registerPauseCommand(program);
  registerResumeCommand(program);
  registerSpeedCommand(program);
  registerSetCommand(program);
  registerWriteCommand(program);
  registerCallCommand(program);
  registerInjectCommand(program);
  registerSpawnCommand(program);
  registerRemoveCommand(program);
  registerLoadCommand(program);
  registerUnloadCommand(program);
  registerResetCommand(program);
  registerAdapterCommand(program);
  registerProbeCommand(program);

  program.commandsGroup("Content:");
  registerInitCommand(program);
  registerValidateCommand(program);
  registerLintCommand(program);
  registerTemplatesCommand(program);
  registerModelsCommand(program);

  program.commandsGroup("Integrate:");
  registerLeCommand(program);
  registerSkillCommand(program);
  registerUpgradeCommand(program);

  program.commandsGroup("Shell:");
  registerCompletionCommand(program);
  program.helpCommand("help [command]", "Show help for a command");

  return program;
}

// Only run when executed directly, not when imported in tests.
// `import.meta.main` is the cross-platform direct-execution signal.
const isDirectExecution = import.meta.main ?? import.meta.path === Bun.main;

if (isDirectExecution) {
  if (process.argv.at(-1) === OPCUA_WORKER_ARG && process.argv.length <= 3) {
    try {
      const { runOpcuaWorker } = await import("./lib/probe/opcua-worker.ts");
      process.exit(await runOpcuaWorker());
    } catch {
      process.stderr.write(
        "OPC UA worker failed. Check listener readiness and temporary PKI permissions.\n",
      );
      process.exit(4);
    }
  }
  if (await maybeHandleBackgroundUpdateCheck()) {
    process.exit(0);
  }
  setDebugMode(Bun.env["MIRAVO_DEBUG"] === "1" || process.argv.includes("--debug"));
  try {
    const manifest = await import("./_embedded-manifest.ts");
    const { contentEntries } = manifest as {
      contentEntries: Array<{ path: string; file: string }>;
    };
    const { dirname, join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { mkdirSync } = await import("node:fs");
    const { registerEmbeddedContentDir } = await import("@miravo/core");

    const contentKey = Bun.hash(contentEntries.map((entry) => entry.path).join("\n")).toString(36);
    const contentDir = join(tmpdir(), `miravo-embedded-${contentKey}`);
    mkdirSync(contentDir, { recursive: true });

    for (const entry of contentEntries) {
      const target = join(contentDir, entry.path);
      mkdirSync(dirname(target), { recursive: true });
      await Bun.write(target, Bun.file(entry.file));
    }

    registerEmbeddedContentDir(contentDir);
  } catch {}
  try {
    await createProgram().parseAsync();
  } catch (error) {
    handleFatalCliError(error);
  }
}
