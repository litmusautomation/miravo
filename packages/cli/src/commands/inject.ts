import { confirm, intro, isCancel, outro, select } from "@clack/prompts";
import type { EngineCommand } from "@miravo/shared";
import { CONTROL_CMD_TIMEOUT_MS, MiravoError } from "@miravo/shared";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  executeAdminCommand,
  getAdminState,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import {
  handleCommandError,
  handleCommandResult,
  UsageError,
  writeCliWarning,
} from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";
import { writeOutput } from "../logger.ts";

interface InjectOptions {
  readonly clear?: boolean;
  readonly gradual?: boolean;
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

/**
 * Register the `miravo inject` command with the root Commander program.
 * Triggers or clears a fault on a running asset via the admin HTTP server.
 */
export function registerInjectCommand(program: MiravoCommand): void {
  program
    .command("inject [assetId] [fault]")
    .description("Trigger or clear a fault")
    .option("--clear", "Clear the fault instead of triggering it")
    .option("--gradual", "Run the declared precursor before activating the fault")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo inject", "Pick an asset and fault interactively"],
      ["miravo inject pump-001 cavitation", "Trigger a fault"],
      ["miravo inject pump-001 bearing_wear --gradual", "Run the fault's precursor"],
      ["miravo inject pump-001 cavitation --clear", "Clear the fault"],
    ])
    .action(
      async (assetId: string | undefined, fault: string | undefined, options: InjectOptions) => {
        await injectAction(assetId, fault, options);
      },
    );
}

async function injectAction(
  assetId: string | undefined,
  fault: string | undefined,
  options: InjectOptions,
): Promise<void> {
  try {
    if ((!assetId || !fault) && (!process.stdout.isTTY || !process.stdin.isTTY)) {
      throw new MiravoError(
        "Interactive mode needs a terminal.",
        "Run 'miravo inject <asset> <fault>' or use a TTY.",
      );
    }

    const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
    const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
    const stateResult = (await getAdminState(adminUrl, timeoutMs, options.json)) as StateSnapshot;

    let targetAsset = assetId;
    let targetFault = fault;

    if (!targetAsset || !targetFault) {
      if (!process.stdout.isTTY || !process.stdin.isTTY) {
        throw new MiravoError(
          "Interactive mode needs a terminal.",
          "Run 'miravo inject <asset> <fault>' or use a TTY.",
        );
      }

      const picked = await pickAssetAndFault(stateResult, options.clear ?? false);
      if (!picked) return;

      targetAsset = picked.assetId;
      targetFault = picked.fault;
    }

    const command: EngineCommand = options.clear
      ? { type: "clearFault", assetId: targetAsset, fault: targetFault }
      : {
          type: "triggerFault",
          assetId: targetAsset,
          fault: targetFault,
          gradual: options.gradual,
        };

    const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);

    const notActive = !result.success && isNotActive(result.data);

    if (result.success) {
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        writeOutput(
          options.clear || options.gradual
            ? result.message
            : describeInjection(targetAsset, targetFault, result.data, options),
        );
      }
    } else if (notActive) {
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else writeCliWarning(result.message, result.error);
    } else {
      handleCommandResult(result, options.json);
    }
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

function isNotActive(data: unknown): boolean {
  return (
    typeof data === "object" && data !== null && "reason" in data && data.reason === "not_active"
  );
}

function describeInjection(
  assetId: string,
  fault: string,
  data: unknown,
  options: InjectOptions,
): string {
  const info = (typeof data === "object" && data !== null ? data : {}) as {
    durationSeconds?: number | null;
    timeMultiplier?: number;
  };
  const multiplier = info.timeMultiplier ?? 1;
  let lasts = "stays active until cleared";
  if (typeof info.durationSeconds === "number") {
    const wall = info.durationSeconds / multiplier;
    lasts = `lasts ${info.durationSeconds} s simulated`;
    if (multiplier !== 1) lasts += ` (~${Number(wall.toFixed(1))} s at ${multiplier}x)`;
  }
  const adminFlag = options.adminUrl ? ` --admin-url ${options.adminUrl}` : "";
  return `Injected ${fault} on ${assetId}: ${lasts}. Clear: miravo inject ${assetId} ${fault} --clear${adminFlag}`;
}

interface StateSnapshot {
  readonly models: ReadonlyArray<{
    readonly name: string;
    readonly faultNames: readonly string[];
  }>;
  readonly assets: ReadonlyArray<{
    readonly id: string;
    readonly model: string;
    readonly lifecycleStage: string;
    readonly activeFaults: readonly string[];
  }>;
}

async function pickAssetAndFault(
  state: StateSnapshot,
  clearing: boolean,
): Promise<{ assetId: string; fault: string } | null> {
  if (state.assets.length === 0) {
    throw new UsageError(
      "no assets running",
      "Start a factory with `miravo start -t <template>`, then retry.",
    );
  }

  intro(clearing ? "Clear a fault" : "Inject a fault");

  const assetChoice = await select({
    message: "Which asset?",
    options: state.assets.map((inst) => ({
      value: inst.id,
      label: inst.id,
      hint: `${inst.model} · ${inst.lifecycleStage}${inst.activeFaults.length > 0 ? ` · faults: ${inst.activeFaults.join(", ")}` : ""}`,
    })),
  });

  if (isCancel(assetChoice)) {
    outro("Cancelled.");
    return null;
  }

  const selectedAsset = state.assets.find((i) => i.id === assetChoice);
  if (!selectedAsset) return null;

  const model = state.models.find((m) => m.name === selectedAsset.model);
  const availableFaults = clearing ? selectedAsset.activeFaults : (model?.faultNames ?? []);

  if (availableFaults.length === 0) {
    const reason = clearing
      ? `No active faults on ${selectedAsset.id}.`
      : `Model "${selectedAsset.model}" has no defined faults.`;
    outro(reason);
    return null;
  }

  const faultChoice = await select({
    message: clearing ? "Which fault to clear?" : "Which fault to trigger?",
    options: availableFaults.map((f) => ({
      value: f,
      label: f,
    })),
  });

  if (isCancel(faultChoice)) {
    outro("Cancelled.");
    return null;
  }

  const action = clearing ? "Clear" : "Trigger";
  const confirmed = await confirm({
    message: `${action} ${faultChoice as string} on ${assetChoice as string}?`,
  });

  if (isCancel(confirmed) || !confirmed) {
    outro("Cancelled.");
    return null;
  }

  return { assetId: assetChoice as string, fault: faultChoice as string };
}
