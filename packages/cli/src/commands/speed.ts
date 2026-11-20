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
import { parsePositiveFloat, parseTimeoutSeconds } from "../lib/parse.ts";

interface SpeedOptions {
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerSpeedCommand(program: MiravoCommand): void {
  program
    .command("speed")
    .argument("<multiplier>", "Time multiplier, above 0", parsePositiveFloat)
    .description("Set the time multiplier")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo speed 10", "Run at 10x real time"],
      ["miravo speed 0.5", "Run at half speed"],
    ])
    .action(async (multiplier: number, options: SpeedOptions) => {
      try {
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const command: EngineCommand = { type: "setSpeed", multiplier };
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
