import type { EngineCommand } from "@miravo/shared";
import { CONTROL_CMD_TIMEOUT_MS } from "@miravo/shared";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  executeAdminCommand,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import { handleCommandError, handleCommandResult } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";

interface PauseResumeOptions {
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerPauseCommand(program: MiravoCommand): void {
  program
    .command("pause")
    .description("Pause the simulation")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([["miravo pause", "Pause the running factory"]])
    .action(async (options: PauseResumeOptions) => {
      try {
        await sendSimpleCommand("pause", options);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}

export function registerResumeCommand(program: MiravoCommand): void {
  program
    .command("resume")
    .description("Resume a paused simulation")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([["miravo resume", "Resume the paused factory"]])
    .action(async (options: PauseResumeOptions) => {
      try {
        await sendSimpleCommand("resume", options);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}

async function sendSimpleCommand(
  type: "pause" | "resume",
  options: PauseResumeOptions,
): Promise<void> {
  const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
  const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
  const command: EngineCommand = { type };
  const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
  handleCommandResult(result, options.json);
}
