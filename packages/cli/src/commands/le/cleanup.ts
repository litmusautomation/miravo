import { MiravoError } from "@miravo/shared";
import { handleCommandError } from "../../lib/cli-errors.ts";
import type { MiravoCommand } from "../../lib/cli-help.ts";
import { resolveLeAuth } from "../../lib/le/le-auth.ts";
import { buildCleanupPlan, executeCleanup } from "../../lib/le/le-cleanup.ts";
import {
  parseScopeOption,
  writePlanOutput,
  writeStatusMessage,
} from "../../lib/le/le-cli-helpers.ts";
import { isRetryableLEError, LEClient } from "../../lib/le/le-client.ts";
import { checkLeConnectivity } from "../../lib/le/le-connection-test.ts";
import { LEDeviceHub } from "../../lib/le/le-devicehub.ts";
import { LEDigitalTwins } from "../../lib/le/le-digital-twins.ts";
import type { ApplyScope } from "../../lib/le/le-plan.ts";
import { resolveTemplateEntryId } from "../../lib/le/le-static-planner.ts";
import { resolveMiravoId } from "../../lib/miravo-id.ts";
import { createCatalog, resolveTemplateReference } from "../../lib/template-locator.ts";
import { writeOutput } from "../../logger.ts";

const DEFAULT_CLEANUP_SCOPE: ApplyScope[] = ["assets", "models", "devices"];

interface CleanupLeOptions {
  readonly target?: string;
  readonly leHostname?: string;
  readonly template?: string;
  readonly scope?: string;
  readonly area?: string;
  readonly line?: string;
  readonly asset?: string;
  readonly allManaged?: boolean;
  readonly allInstances?: boolean;
  readonly dryRun?: boolean;
  readonly json?: boolean;
  readonly yes?: boolean;
}

export function registerLeCleanupCommand(le: MiravoCommand): void {
  le.command("cleanup")
    .description("Delete Miravo-managed resources from Litmus Edge")
    .option("--target <label>", "Saved target label")
    .option("--le-hostname <host>", "Litmus Edge hostname or IP [env: LITMUS_EDGE_HOSTNAME]")
    .option("-t, --template <id|path>", "Template ID, name, or path (scoped cleanup)")
    .option("--scope <scope>", `Resources to delete [default: ${DEFAULT_CLEANUP_SCOPE.join(",")}]`)
    .option("--area <name>", "Filter by area name")
    .option("--line <name>", "Filter by line name")
    .option("--asset <id>", "Filter by asset ID")
    .option("--all-instances", "Also delete what other Miravo instances applied", false)
    .option("--all-managed", "Delete everything Miravo manages", false)
    .option("--dry-run", "Print the plan without deleting", false)
    .option("--json", "Print the plan as JSON", false)
    .option("-y, --yes", "Skip the confirmation prompt", false)
    .examples([
      ["miravo le cleanup --target demo -t smart-factory --dry-run", "Preview the deletions"],
      [
        "miravo le cleanup --target demo -t smart-factory --all-instances",
        "Include other Miravo instances",
      ],
      ["miravo le cleanup --target demo --all-managed --yes", "Delete everything Miravo manages"],
    ])
    .notes("Safe to re-run: a second run finds nothing left to delete.")
    .action(async (options: CleanupLeOptions) => {
      try {
        const jsonOutput = options.json ?? false;
        const writeStatus = (msg: string): void => writeStatusMessage(jsonOutput, msg, writeOutput);

        const leConfig = await resolveLeAuth({
          target: options.target,
          leHostname: options.leHostname,
        });

        const scopeResult = parseScopeOption(options.scope, DEFAULT_CLEANUP_SCOPE);
        if (!scopeResult.scope) {
          throw new MiravoError(
            scopeResult.error ?? "Invalid --scope value.",
            `Use --scope with comma-separated values: ${DEFAULT_CLEANUP_SCOPE.join(",")}.`,
          );
        }
        const scope = scopeResult.scope;

        let templateId = "all-managed";
        if (!options.allManaged) {
          if (!options.template) {
            throw new MiravoError(
              "Provide --template or use --all-managed to clean all.",
              "Pass -t <name|path>, or pass --all-managed to clean all Miravo-managed resources.",
            );
          }
          const catalog = createCatalog();
          const templateRef = await resolveTemplateReference(options.template, catalog);
          templateId = await resolveTemplateEntryId(templateRef.path, templateRef.templateId);
        }

        const client = new LEClient(leConfig);
        const hub = new LEDeviceHub(client);
        const dt = new LEDigitalTwins(client);

        writeStatus("Checking Litmus Edge connectivity...");
        await checkLeConnectivity(client, hub, scope);

        const cleanupOpts = {
          miravoId: await resolveMiravoId(),
          allInstances: options.allInstances ?? false,
          templateId,
          targetHost: leConfig.hostname,
          scope,
          filters: { area: options.area, line: options.line, asset: options.asset },
          allManaged: options.allManaged ?? false,
          dryRun: options.dryRun ?? false,
        };

        const maxAttempts = 3;
        let attempt = 0;
        let totalDeleted = 0;

        while (attempt < maxAttempts) {
          attempt++;
          try {
            const planResult = await buildCleanupPlan(hub, dt, cleanupOpts);

            if (planResult.plan.entries.length === 0) {
              if (attempt === 1) {
                if (jsonOutput) {
                  writePlanOutput(planResult.plan, true, writeOutput);
                } else {
                  writeOutput("No Miravo-managed resources found to clean up.");
                }
              } else {
                if (!jsonOutput) writeOutput("");
                writeStatus(`Deleted ${totalDeleted} resources.`);
              }
              return;
            }

            if (options.dryRun) {
              writePlanOutput(planResult.plan, jsonOutput, writeOutput);
              return;
            }

            const blockers = planResult.plan.entries.filter((e) => e.action === "blocked");
            if (blockers.length > 0) {
              writePlanOutput(planResult.plan, jsonOutput, writeOutput);
              writeStatus(`${blockers.length} change(s) blocked. Resolve them and re-run.`);
              process.exitCode = 1;
              return;
            }

            if (attempt === 1) {
              if (jsonOutput) {
                writePlanOutput(planResult.plan, true, writeOutput);
              } else {
                writeOutput(
                  `Found ${planResult.plan.entries.length} managed resources to delete:\n`,
                );
                for (const entry of planResult.plan.entries) {
                  writeOutput(`  DELETE ${entry.resourceType} ${entry.name}`);
                }
                writeOutput("");
              }

              if (!options.yes) {
                writeStatus("Pass --yes to delete, or --dry-run to preview.");
                process.exitCode = 1;
                return;
              }
            }

            const result = await executeCleanup(hub, dt, planResult, {
              ...cleanupOpts,
              onProgress: (msg) => writeStatus(msg),
            });

            totalDeleted += result.deleted;

            if (!jsonOutput) writeOutput("");
            if (result.failed > 0) {
              writeStatus(`Done with errors: ${totalDeleted} deleted, ${result.failed} failed.`);
              process.exitCode = 1;
            } else {
              writeStatus(`Deleted ${totalDeleted} resources.`);
            }
            return;
          } catch (err) {
            if (
              attempt < maxAttempts &&
              !options.dryRun &&
              options.yes &&
              isRetryableLEError(err)
            ) {
              writeStatus(
                `Attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}. Retrying in 3s...`,
              );
              await Bun.sleep(3000);
              continue;
            }
            throw err;
          }
        }
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
