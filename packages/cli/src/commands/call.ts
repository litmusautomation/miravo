import {
  CONTROL_CMD_TIMEOUT_MS,
  InvokeMethodCommandSchema,
  isScalarCompatibleWithDataType,
} from "@miravo/shared";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  executeAdminCommand,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import { handleCommandError, handleCommandResult, UsageError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";
import { type ControlOptions, discoverControlAsset } from "./write.ts";

interface CallOptions extends ControlOptions {
  readonly arguments: string;
}

export function registerCallCommand(program: MiravoCommand): void {
  program
    .command("call")
    .argument("<asset>", "Asset ID")
    .argument("<method>", "Executable method name")
    .description("Call a model-defined executable method atomically")
    .option("--arguments <json>", "Named input arguments as a JSON object", "{}")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .notes(
      "Arguments must match the method's declared types and enums.\nDescriptive methods are not executable. Rejected calls change nothing.",
    )
    .examples([
      ["miravo call pump-001 Stop --json"],
      ["miravo call pump-001 SetSpeed --arguments '{\"speed_rpm\":1200}' --json"],
    ])
    .action(async (assetId: string, method: string, options: CallOptions) => {
      try {
        let inputs: unknown;
        try {
          inputs = JSON.parse(options.arguments);
        } catch {
          throw new UsageError(
            "Invalid arguments JSON.",
            "Pass a JSON object of named scalar arguments.",
          );
        }
        const parsed = InvokeMethodCommandSchema.safeParse({
          type: "invokeMethod",
          assetId,
          method,
          arguments: inputs,
        });
        if (!parsed.success)
          throw new UsageError(
            "Invalid method arguments.",
            "Pass a JSON object containing only finite numbers, strings, or Booleans.",
          );
        const command = parsed.data;
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const detail = await discoverControlAsset(adminUrl, assetId, options);
        const declared = detail.controls.methods.find((candidate) => candidate.name === method);
        if (!declared) {
          handleCommandResult(
            {
              success: false,
              message: `Method "${method}" is not executable.`,
              error: "Select an executable method from the asset controls.",
            },
            options.json,
          );
          return;
        }
        const argumentsMap = command.arguments ?? {};
        for (const [name, argument] of Object.entries(declared.arguments)) {
          const value = argumentsMap[name];
          if (
            value === undefined ||
            !isScalarCompatibleWithDataType(value, argument.data_type) ||
            (argument.enum_values &&
              typeof value === "string" &&
              !argument.enum_values.includes(value))
          )
            throw new UsageError(
              `Invalid or missing argument "${name}".`,
              `Pass a ${argument.data_type} value${argument.enum_values ? ` from: ${argument.enum_values.join(", ")}` : ""}.`,
            );
        }
        for (const name of Object.keys(argumentsMap)) {
          if (!Object.hasOwn(declared.arguments, name))
            throw new UsageError(
              `Unknown argument "${name}".`,
              `Use declared arguments: ${Object.keys(declared.arguments).join(", ") || "(none)"}.`,
            );
        }
        const result = await executeAdminCommand(
          adminUrl,
          command,
          options.timeout ?? CONTROL_CMD_TIMEOUT_MS,
          options.json,
        );
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
