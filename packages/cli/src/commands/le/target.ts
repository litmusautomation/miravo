import { MiravoError } from "@miravo/shared";
import { colors } from "consola/utils";
import { handleCommandError } from "../../lib/cli-errors.ts";
import type { MiravoCommand } from "../../lib/cli-help.ts";
import { confirmDestructiveAction } from "../../lib/confirm.ts";
import {
  assertSupportedTargetIntegration,
  testLeConnection,
} from "../../lib/le/le-connection-test.ts";
import {
  addTarget,
  DEFAULT_INTEGRATION_ID,
  getTarget,
  getTargetByLabel,
  type LETarget,
  loadTargets,
  removeTarget,
  updateTarget,
} from "../../lib/le/le-targets.ts";
import { MIN_TESTED_LITMUS_EDGE_VERSION } from "../../lib/le/le-version.ts";
import { readSecret } from "../../lib/secret-input.ts";
import { writeOutput } from "../../logger.ts";
import { formatKeyValue, formatTable } from "../../output.ts";

interface SharedOptions {
  readonly json?: boolean;
}

interface AddTargetOptions extends SharedOptions {
  readonly label?: string;
  readonly hostname?: string;
  readonly apiTokenStdin?: boolean;
  readonly sourceHostname?: string;
}

interface UpdateTargetOptions extends SharedOptions {
  readonly label?: string;
  readonly hostname?: string;
  readonly apiTokenStdin?: boolean;
  readonly sourceHostname?: string;
}

interface InspectTargetOptions extends SharedOptions {
  readonly showToken?: boolean;
}

interface RemoveTargetOptions {
  readonly yes?: boolean;
}

function maskToken(token: string): string {
  if (token.length <= 8) return "••••••••";
  return `${"•".repeat(token.length - 4)}${token.slice(-4)}`;
}

function userError(message: string, fix: string): MiravoError {
  return new MiravoError(message, fix);
}

async function resolveTargetByIdOrLabel(idOrLabel: string): Promise<LETarget> {
  const byId = await getTarget(idOrLabel);
  if (byId) return byId;

  const targets = await loadTargets();
  const lower = idOrLabel.toLowerCase();
  const labelMatches = targets.filter((target) => target.label.toLowerCase() === lower);

  if (labelMatches.length === 1) return labelMatches[0] as LETarget;
  if (labelMatches.length > 1) {
    const ids = labelMatches.map((target) => target.id).join(", ");
    throw userError(`Multiple targets use label "${idOrLabel}".`, `Use an id instead (${ids}).`);
  }

  throw userError(
    `Target "${idOrLabel}" not found.`,
    "Use 'miravo le target list' to inspect ids and labels.",
  );
}

function printTargetDetails(
  target: LETarget,
  options: {
    readonly json?: boolean | undefined;
    readonly showToken?: boolean | undefined;
  },
): void {
  const token = options.showToken ? target.apiToken : maskToken(target.apiToken);
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ...target,
          apiToken: token,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  writeOutput(
    formatKeyValue([
      ["Id", target.id],
      ["Label", target.label],
      ["Integration", target.integrationId],
      ["Hostname", target.hostname],
      ["Source Host", target.sourceHostname],
      ["API Token", token],
      ["Last Used", target.lastUsedAt ? new Date(target.lastUsedAt).toISOString() : "never"],
    ]),
  );
}

function printTargetList(targets: readonly LETarget[], jsonOutput: boolean | undefined): void {
  if (jsonOutput) {
    process.stdout.write(
      `${JSON.stringify(
        targets.map((target) => ({
          ...target,
          apiToken: maskToken(target.apiToken),
        })),
        null,
        2,
      )}\n`,
    );
    return;
  }

  if (targets.length === 0) {
    writeOutput("No targets configured.");
    return;
  }

  writeOutput(
    formatTable(
      {
        id: colors.dim("Id"),
        label: colors.dim("Label"),
        integration: colors.dim("Integration"),
        hostname: colors.dim("Hostname"),
        sourceHost: colors.dim("Source Host"),
        lastUsed: colors.dim("Last Used"),
      },
      targets.map((target) => ({
        id: target.id,
        label: target.label,
        integration: target.integrationId,
        hostname: target.hostname,
        sourceHost: target.sourceHostname,
        lastUsed: target.lastUsedAt ? new Date(target.lastUsedAt).toISOString() : "never",
      })),
    ),
  );
}

export function registerLeTargetCommand(le: MiravoCommand): void {
  const targetCommand = le
    .command("target")
    .description("Manage saved Litmus Edge targets")
    .examples([
      ["miravo le target list", "List saved targets"],
      ["miravo le target test demo", "Test a target's connection"],
    ]);

  targetCommand
    .command("list")
    .description("List saved targets")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo le target list", "List saved targets"],
      ["miravo le target list --json", "Print JSON"],
    ])
    .action(async (options: SharedOptions) => {
      try {
        const targets = await loadTargets();
        printTargetList(targets, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });

  targetCommand
    .command("add")
    .description("Save a target")
    .requiredOption("--label <label>", "Target label")
    .requiredOption("--hostname <host>", "Litmus Edge hostname or IP")
    .requiredOption("--source-hostname <host>", "Host Litmus Edge uses to reach Miravo")
    .option("--api-token-stdin", "Read the API token from stdin")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo le target add --label demo --hostname le.local --source-hostname 10.0.0.5"],
    ])
    .notes(
      'Tokens are never flag values: enter one at the prompt, or pipe it in:\nprintf %s "$TOKEN" | miravo le target add ... --api-token-stdin',
    )
    .action(async (options: AddTargetOptions) => {
      try {
        const existing = await getTargetByLabel(options.label as string);
        if (existing) {
          throw userError(
            `Target label "${options.label}" already exists. Use 'miravo le target update ${existing.id}' instead.`,
            `Choose a different --label or update ${existing.id}.`,
          );
        }

        const apiToken = await readSecret({
          stdin: options.apiTokenStdin,
          stdinFlag: "--api-token-stdin",
          prompt: "Litmus Edge API token",
        });
        const created = await addTarget({
          integrationId: DEFAULT_INTEGRATION_ID,
          label: options.label as string,
          hostname: options.hostname as string,
          apiToken,
          sourceHostname: options.sourceHostname as string,
        });
        printTargetDetails(created, { json: options.json });
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });

  targetCommand
    .command("inspect <idOrLabel>")
    .description("Show a saved target")
    .option("--show-token", "Print the full API token", false)
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo le target inspect demo", "Show a target"],
      ["miravo le target inspect demo --show-token", "Show it with the full token"],
    ])
    .action(async (idOrLabel: string, options: InspectTargetOptions) => {
      try {
        const resolved = await resolveTargetByIdOrLabel(idOrLabel);
        printTargetDetails(resolved, options);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });

  targetCommand
    .command("update <idOrLabel>")
    .description("Update a saved target")
    .option("--label <label>", "New target label")
    .option("--hostname <host>", "New Litmus Edge hostname or IP")
    .option("--api-token-stdin", "Read the new API token from stdin")
    .option("--source-hostname <host>", "New host Litmus Edge uses to reach Miravo")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo le target update demo --hostname 10.0.0.21", "Change the hostname"],
      ["miravo le target update demo --api-token-stdin", "Rotate the token from stdin"],
    ])
    .action(async (idOrLabel: string, options: UpdateTargetOptions) => {
      try {
        const resolved = await resolveTargetByIdOrLabel(idOrLabel);
        const hasUpdates =
          options.label !== undefined ||
          options.hostname !== undefined ||
          options.apiTokenStdin === true ||
          options.sourceHostname !== undefined;
        if (!hasUpdates) {
          throw userError(
            "No updates provided.",
            "Pass at least one of --label, --hostname, --api-token-stdin, or --source-hostname.",
          );
        }
        if (options.label !== undefined) {
          const byLabel = await getTargetByLabel(options.label);
          if (byLabel && byLabel.id !== resolved.id) {
            throw userError(
              `Target label "${options.label}" already exists. Choose a different label.`,
              "Choose a unique --label value.",
            );
          }
        }

        const apiToken = options.apiTokenStdin
          ? await readSecret({
              stdin: true,
              stdinFlag: "--api-token-stdin",
              prompt: "Litmus Edge API token",
            })
          : undefined;
        const updated = await updateTarget(resolved.id, {
          label: options.label,
          hostname: options.hostname,
          apiToken,
          sourceHostname: options.sourceHostname,
        });
        if (!updated) {
          throw userError(
            `Target "${resolved.id}" not found.`,
            "Run 'miravo le target list' and retry with an existing id.",
          );
        }
        printTargetDetails(updated, { json: options.json });
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });

  targetCommand
    .command("remove <idOrLabel>")
    .description("Delete a saved target")
    .option("-y, --yes", "Skip the confirmation prompt", false)
    .examples([
      ["miravo le target remove demo", "Confirm, then delete"],
      ["miravo le target remove demo --yes", "Skip the confirmation prompt"],
    ])
    .action(async (idOrLabel: string, options: RemoveTargetOptions) => {
      try {
        const resolved = await resolveTargetByIdOrLabel(idOrLabel);
        const confirmed = await confirmDestructiveAction({
          message: `Remove target "${resolved.label}" (${resolved.id})?`,
          yes: options.yes,
          command: `miravo le target remove ${idOrLabel}`,
        });
        if (!confirmed) return;

        const removed = await removeTarget(resolved.id);
        if (!removed) {
          throw userError(
            `Target "${resolved.id}" not found.`,
            "Run 'miravo le target list' and retry with an existing id.",
          );
        }
        writeOutput(`Removed target "${resolved.label}" (${resolved.id}).`);
      } catch (error) {
        handleCommandError(error);
      }
    });

  targetCommand
    .command("test <idOrLabel>")
    .description("Test a saved target's connection")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo le target test demo", "Check the connection"],
      ["miravo le target test demo --json", "Print JSON"],
    ])
    .action(async (idOrLabel: string, options: SharedOptions) => {
      try {
        const resolved = await resolveTargetByIdOrLabel(idOrLabel);
        assertSupportedTargetIntegration(resolved);
        const result = await testLeConnection({
          hostname: resolved.hostname,
          apiToken: resolved.apiToken,
          sourceHostname: resolved.sourceHostname,
        });

        if (options.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          if (!result.connected) process.exitCode = 1;
          return;
        }

        if (result.connected) {
          const rows: Array<readonly [string, string]> = [
            ["Status", "connected"],
            ["Hostname", result.hostname],
            ["Litmus Edge", result.litmusEdgeVersion ? `v${result.litmusEdgeVersion}` : "unknown"],
            ["Minimum Tested", `v${MIN_TESTED_LITMUS_EDGE_VERSION}`],
            ["Source Host", result.sourceHostname],
          ];
          if (result.warning) rows.push(["Warning", result.warning]);
          writeOutput(formatKeyValue(rows));
          return;
        }

        writeOutput(
          formatKeyValue([
            ["Status", "failed"],
            ["Error", result.error],
          ]),
        );
        process.exitCode = 1;
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
