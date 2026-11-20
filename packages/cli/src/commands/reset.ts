import type { EngineCommand } from "@miravo/shared";
import { CONTROL_CMD_TIMEOUT_MS } from "@miravo/shared";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  executeAdminCommand,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import { handleCommandError, handleCommandResult } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { confirmDestructiveAction } from "../lib/confirm.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";

interface ResetOptions {
  readonly json?: boolean;
  readonly yes?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerResetCommand(program: MiravoCommand): void {
  program
    .command("reset")
    .description("Remove all assets and templates")
    .option("-y, --yes", "Skip the confirmation prompt", false)
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo reset", "Remove all assets and templates"],
      ["miravo reset --yes", "Skip the confirmation prompt"],
    ])
    .action(async (options: ResetOptions) => {
      try {
        const confirmed = await confirmDestructiveAction({
          message: "Remove all assets and templates, and save the empty factory?",
          yes: options.yes,
          command: "miravo reset",
        });
        if (!confirmed) return;

        const command: EngineCommand = { type: "resetFactory" };
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
