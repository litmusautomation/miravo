import type { EngineCommand } from "@miravo/shared";
import { CONTROL_CMD_TIMEOUT_MS, MiravoError, validateAssetNameInput } from "@miravo/shared";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  executeAdminCommand,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import { handleCommandError, handleCommandResult } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parsePositiveInt, parseProtocolScopeList, parseTimeoutSeconds } from "../lib/parse.ts";

interface SpawnOptions {
  readonly count?: number;
  readonly id?: string;
  readonly prefix?: string;
  readonly protocols?: ReturnType<typeof parseProtocolScopeList>;
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerSpawnCommand(program: MiravoCommand): void {
  program
    .command("spawn <model>")
    .description("Add assets from a model")
    .option("-c, --count <n>", "Number of assets to add [default: 1]", parsePositiveInt)
    .option("--id <assetId>", "Exact asset ID (one asset only)")
    .option("--prefix <prefix>", "Prefix for generated asset IDs")
    .option("--protocols <list>", "Protocols to expose, e.g. mqtt,opcua", parseProtocolScopeList)
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo spawn centrifugal-pump", "Add one asset"],
      ["miravo spawn centrifugal-pump --id qa-pump-001", "Add one asset with a fixed ID"],
      ["miravo spawn centrifugal-pump --prefix line-a -c 5", "Add five assets"],
      ["miravo spawn centrifugal-pump --protocols mqtt", "Expose over MQTT only"],
    ])
    .notes("Not idempotent: every run adds new assets.")
    .action(async (model: string, options: SpawnOptions) => {
      try {
        if (options.id !== undefined && options.prefix !== undefined) {
          throw new MiravoError(
            `Cannot combine --id "${options.id}" with --prefix "${options.prefix}".`,
            "Choose either one exact id or one generated-id prefix.",
          );
        }
        if (options.id !== undefined && (options.count ?? 1) !== 1) {
          throw new MiravoError(
            `Exact asset id "${options.id}" only works with --count 1.`,
            "Use --count 1 with --id, or use --prefix to generate multiple ids.",
          );
        }
        if (options.id !== undefined) {
          const validationMessage = validateAssetNameInput(options.id);
          if (validationMessage) {
            throw new MiravoError(`Invalid --id "${options.id}".`, validationMessage);
          }
        }
        if (options.prefix !== undefined) {
          const validationMessage = validateAssetNameInput(options.prefix);
          if (validationMessage) {
            throw new MiravoError(`Invalid --prefix "${options.prefix}".`, validationMessage);
          }
        }

        const command: EngineCommand = {
          type: "spawn",
          model,
          count: options.count ?? 1,
          ...(options.id !== undefined ? { assetName: options.id } : {}),
          ...(options.prefix !== undefined ? { assetPrefix: options.prefix } : {}),
          ...(options.protocols !== undefined ? { protocolScope: options.protocols } : {}),
        };
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
