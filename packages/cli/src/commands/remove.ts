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

interface RemoveOptions {
  readonly json?: boolean;
  readonly yes?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerRemoveCommand(program: MiravoCommand): void {
  program
    .command("remove <assetId>")
    .description("Remove one running asset")
    .option("-y, --yes", "Skip the confirmation prompt", false)
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo remove pump-001", "Remove an asset"],
      ["miravo remove pump-001 --yes", "Remove without prompting"],
    ])
    .action(async (assetId: string, options: RemoveOptions) => {
      try {
        const confirmed = await confirmDestructiveAction({
          message: `Remove asset "${assetId}"?`,
          yes: options.yes,
          command: `miravo remove ${assetId}`,
        });
        if (!confirmed) return;

        const command: EngineCommand = { type: "removeAsset", assetId: assetId };
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
