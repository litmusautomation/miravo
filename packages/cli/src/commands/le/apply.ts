import type { ProtocolName } from "@miravo/shared";
import { MiravoError, ProtocolNameSchema } from "@miravo/shared";
import { handleCommandError, writeCliWarning } from "../../lib/cli-errors.ts";
import type { MiravoCommand } from "../../lib/cli-help.ts";
import { confirmDestructiveAction } from "../../lib/confirm.ts";
import { buildApplyPlan, executePlan } from "../../lib/le/le-apply.ts";
import { resolveLeAuth, resolveSourceEndpoint } from "../../lib/le/le-auth.ts";
import {
  parseScopeOption,
  writePlanOutput,
  writeStatusMessage,
} from "../../lib/le/le-cli-helpers.ts";
import { LEClient } from "../../lib/le/le-client.ts";
import { checkLeConnectivity } from "../../lib/le/le-connection-test.ts";
import { LEDeviceHub } from "../../lib/le/le-devicehub.ts";
import { LEDigitalTwins } from "../../lib/le/le-digital-twins.ts";
import { parseExposedPorts } from "../../lib/le/le-endpoint.ts";
import type { ApplyScope } from "../../lib/le/le-plan.ts";
import { renderPlanHuman } from "../../lib/le/le-plan.ts";
import {
  buildDesiredStateFromTemplate,
  skippedAssetProtocols,
} from "../../lib/le/le-static-planner.ts";
import { resolveMiravoId } from "../../lib/miravo-id.ts";
import { createCatalog, resolveTemplateReference } from "../../lib/template-locator.ts";
import { writeOutput } from "../../logger.ts";

const DEFAULT_SCOPE: ApplyScope[] = ["devices", "models", "assets"];

function parseIfUnmanagedPolicy(raw: string | undefined): {
  readonly policy?: "fail" | "skip" | undefined;
  readonly error?: string | undefined;
} {
  const normalized = raw?.trim();
  if (!normalized) return { policy: "fail" };
  if (normalized === "fail" || normalized === "skip") return { policy: normalized };
  return { error: `invalid --if-unmanaged value "${raw}". Valid values: fail, skip.` };
}

interface ApplyLeOptions {
  readonly target?: string;
  readonly leHostname?: string;
  readonly template?: string;
  readonly protocol?: string;
  readonly scope?: string;
  readonly area?: string;
  readonly line?: string;
  readonly asset?: string;
  readonly sourceHostname?: string;
  readonly exposedPort?: string[];
  readonly ifUnmanaged?: string;
  readonly dryRun?: boolean;
  readonly json?: boolean;
  readonly yes?: boolean;
}

export function registerLeApplyCommand(le: MiravoCommand): void {
  le.command("apply")
    .description("Create or update resources in Litmus Edge")
    .option("--target <label>", "Saved target label")
    .option("--le-hostname <host>", "Litmus Edge hostname or IP [env: LITMUS_EDGE_HOSTNAME]")
    .requiredOption("-t, --template <id|path>", "Template ID, name, or path")
    .option("--protocol <name>", "Apply only this protocol: mqtt, opcua, or modbus")
    .option("--scope <scope>", `Resources to apply [default: ${DEFAULT_SCOPE.join(",")}]`)
    .option("--area <name>", "Filter by area name")
    .option("--line <name>", "Filter by line name")
    .option("--asset <id>", "Filter by asset ID")
    .option(
      "--source-hostname <host>",
      "Host Litmus Edge uses to reach Miravo [env: MIRAVO_SOURCE_HOSTNAME]",
    )
    .option(
      "--exposed-port <protocol=port>",
      "Port Litmus Edge dials instead, e.g. modbus=5502",
      (value: string, prev: string[] = []) => [...prev, value],
    )
    .option("--if-unmanaged <policy>", "On unmanaged collisions: fail or skip", "fail")
    .option("--dry-run", "Print the plan without applying", false)
    .option("--json", "Print the plan as JSON", false)
    .option("-y, --yes", "Skip the confirmation prompt", false)
    .examples([
      ["miravo le apply --target demo -t smart-factory --dry-run", "Preview the plan"],
      ["miravo le apply --target demo -t smart-factory --yes", "Apply without prompting"],
      [
        "miravo le apply --le-hostname le.local -t smart-factory --source-hostname 10.0.0.5 --dry-run",
      ],
    ])
    .notes(
      "Without --protocol, each asset uses its own protocol (opcua when several).\nSafe to re-run: a second run only changes what differs.",
    )
    .action(async (options: ApplyLeOptions) => {
      try {
        const jsonOutput = options.json ?? false;
        const writeStatus = (msg: string): void => writeStatusMessage(jsonOutput, msg, writeOutput);

        const leConfig = await resolveLeAuth({
          target: options.target,
          leHostname: options.leHostname,
        });

        const scopeResult = parseScopeOption(options.scope, DEFAULT_SCOPE);
        if (!scopeResult.scope) {
          throw new MiravoError(
            scopeResult.error ?? "Invalid --scope value.",
            `Use --scope with comma-separated values: ${DEFAULT_SCOPE.join(",")}.`,
          );
        }
        const scope = scopeResult.scope;

        const unmanagedResult = parseIfUnmanagedPolicy(options.ifUnmanaged);
        if (!unmanagedResult.policy) {
          throw new MiravoError(
            unmanagedResult.error ?? "Invalid --if-unmanaged value.",
            "Use --if-unmanaged fail or --if-unmanaged skip.",
          );
        }

        const protocolParse =
          options.protocol !== undefined
            ? ProtocolNameSchema.safeParse(options.protocol)
            : undefined;
        if (protocolParse && !protocolParse.success) {
          throw new MiravoError(
            `Invalid --protocol value "${options.protocol}".`,
            "Use --protocol mqtt, --protocol opcua, or --protocol modbus.",
          );
        }
        const protocol: ProtocolName | undefined = protocolParse?.data;

        const client = new LEClient(leConfig);
        const hub = new LEDeviceHub(client);
        const dt = new LEDigitalTwins(client);

        writeStatus("Checking Litmus Edge connectivity...");
        await checkLeConnectivity(client, hub, scope);

        const { sourceHostname, exposedPorts } = await resolveSourceEndpoint({
          target: options.target,
          sourceHostname: options.sourceHostname,
          exposedPorts: parseExposedPorts(options.exposedPort),
        });

        const catalog = createCatalog();
        const templateRef = await resolveTemplateReference(options.template as string, catalog);
        const templatePath = templateRef.path;

        let defaultProtocolNotified = false;
        const staticPlan = await buildDesiredStateFromTemplate({
          templatePath,
          templateId: templateRef.templateId,
          catalog,
          sourceHostname,
          protocol,
          exposedPorts,
          filters: { area: options.area, line: options.line, asset: options.asset },
          onDefaultProtocol: (p, reason) => {
            if (!defaultProtocolNotified) {
              writeStatus(
                reason === "multiple-protocols"
                  ? `No --protocol given; using ${p} for assets exposed on several protocols.`
                  : `No --protocol given and the template sets none; using ${p}.`,
              );
              defaultProtocolNotified = true;
            }
          },
        });

        const desired = staticPlan.desired;

        if (protocol && staticPlan.skippedAssets.length > 0) {
          const rest = skippedAssetProtocols(staticPlan.skippedAssets);
          writeCliWarning(
            `${staticPlan.skippedAssets.length} asset(s) not applied: not scoped to ${protocol}`,
            `run again with ${rest.map((p) => `--protocol ${p}`).join(" and ")}, or omit --protocol to apply every asset on its own protocol`,
          );
        }

        if (
          desired.devices.length === 0 &&
          desired.models.length === 0 &&
          desired.assets.length === 0
        ) {
          writeCliWarning("nothing to apply for this protocol and these filters");
        }

        const applyOpts = {
          miravoId: await resolveMiravoId(),
          templateId: staticPlan.templateId,
          targetHost: leConfig.hostname,
          sourceHostname,
          scope,
          filters: { area: options.area, line: options.line, asset: options.asset },
          ifUnmanaged: unmanagedResult.policy,
          dryRun: options.dryRun ?? false,
        };

        const { plan, snapshot } = await buildApplyPlan(hub, dt, desired, applyOpts);

        const blockers = plan.entries.filter((e) => e.action === "blocked");
        if (blockers.length > 0 && !options.dryRun) {
          writePlanOutput(plan, jsonOutput, writeOutput);
          writeStatus(`${blockers.length} change(s) blocked. Resolve them and re-run.`);
          process.exitCode = 1;
          return;
        }

        if (options.dryRun) {
          writePlanOutput(plan, jsonOutput, writeOutput);
          return;
        }

        if (jsonOutput) {
          writePlanOutput(plan, true, writeOutput);
        } else {
          writeOutput(renderPlanHuman(plan));
          writeOutput("");
        }

        const changeCount = plan.entries.filter(
          (entry) => entry.action !== "blocked" && entry.action !== "noop",
        ).length;
        if (changeCount > 0) {
          const confirmed = await confirmDestructiveAction({
            yes: options.yes,
            command: "miravo le apply",
            message: `Apply ${changeCount} resource change(s) to Litmus Edge?`,
          });
          if (!confirmed) return;
        }

        const result = await executePlan(
          hub,
          dt,
          plan,
          desired,
          {
            ...applyOpts,
            onProgress: (msg) => writeStatus(msg),
          },
          snapshot,
        );

        if (!jsonOutput) writeOutput("");
        if (result.failed > 0) {
          writeStatus(`Done with errors: ${result.applied} applied, ${result.failed} failed.`);
          process.exitCode = 1;
        } else {
          writeStatus(`Applied ${result.applied} resources.`);
        }
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
