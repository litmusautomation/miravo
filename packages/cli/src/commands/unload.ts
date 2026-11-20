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

interface UnloadOptions {
  readonly json?: boolean;
  readonly yes?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerUnloadCommand(program: MiravoCommand): void {
  program
    .command("unload <template>")
    .description("Unload a template and remove its assets")
    .option("-y, --yes", "Skip the confirmation prompt", false)
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo unload smart-factory", "Unload a template by its id"],
      ["miravo unload smart-factory --yes", "Unload without prompting"],
    ])
    .notes("The template id is the first column of `miravo status`. Standalone assets stay.")
    .action(async (templateId: string, options: UnloadOptions) => {
      try {
        const confirmed = await confirmDestructiveAction({
          message: `Unload template "${templateId}" and remove its assets?`,
          yes: options.yes,
          command: `miravo unload ${templateId}`,
        });
        if (!confirmed) return;

        const command: EngineCommand = { type: "unloadTemplate", templateId };
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
