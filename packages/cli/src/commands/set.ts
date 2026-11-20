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
import { parseFiniteNumber, parseTimeoutSeconds } from "../lib/parse.ts";

interface SetOptions {
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

/**
 * Register the `miravo set` command with the root Commander program.
 * Overrides a numeric parameter on a running asset via the admin HTTP server.
 */
export function registerSetCommand(program: MiravoCommand): void {
  program
    .command("set")
    .argument("<assetId>", "Asset ID, e.g. pump-001")
    .argument("<parameter>", "Numeric parameter name from the asset's model")
    .argument("<value>", "New value, a finite number", parseFiniteNumber)
    .description("Set a numeric parameter on a running asset")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo set pump-001 rated_rpm 3000", "Override a parameter; applies on the next tick"],
      ["miravo set pump-001 setpoint -- -5", "Pass a negative value after --"],
    ])
    .action(async (assetId: string, parameter: string, value: number, options: SetOptions) => {
      try {
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const command: EngineCommand = { type: "setParameter", assetId, parameter, value };
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
