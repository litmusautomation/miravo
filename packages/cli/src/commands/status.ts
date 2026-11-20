import { CONTROL_STATUS_TIMEOUT_MS } from "@miravo/shared";
import { colors } from "consola/utils";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  getAdminSnapshot,
  getAdminViewTokens,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import { EXIT_CODE_INTERRUPTED, handleCommandError, TransportError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { FactoryNotFoundError, resolveFactoryTarget } from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";
import { isPlain, writeOutput } from "../logger.ts";
import {
  buildAssetPayload,
  buildOverviewPayload,
  renderAssetDetail,
  renderOverview,
  type StatusData,
  type StatusRenderContext,
} from "./status-render.ts";

const STATUS_WATCH_INTERVAL_MS = 1000;

interface StatusOptions {
  readonly watch?: boolean;
  readonly asset?: string;
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

/**
 * Register the `miravo status` command with the root Commander program.
 * Shows status of a running factory via the admin HTTP server.
 */
export function registerStatusCommand(program: MiravoCommand): void {
  program
    .command("status")
    .description("Show factory health, templates and standalone assets")
    .option("-w, --watch", "Refresh every second until interrupted")
    .option("--asset <id>", "Show details for one asset")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo status", "Show the factory overview"],
      ["miravo status -w", "Refresh until Ctrl+C"],
      ["miravo status --asset smart-factory-pump-001", "Show one asset"],
      ["miravo status --json", "Print JSON with templates[] and standalone[]"],
    ])
    .action(async (options: StatusOptions) => {
      await statusAction(options);
    });
}

async function statusAction(options: StatusOptions): Promise<void> {
  try {
    const timeoutMs = options.timeout ?? CONTROL_STATUS_TIMEOUT_MS;
    const { adminUrl } = await resolveFactoryTarget(options.adminUrl);
    if (options.watch) {
      await watchMode(adminUrl, options, timeoutMs);
    } else {
      await snapshotMode(adminUrl, options, timeoutMs);
    }
  } catch (error) {
    if (error instanceof FactoryNotFoundError) {
      if (options.json) {
        handleCommandError(new TransportError(error.message, error.fix, "NOT_FOUND"), true);
        return;
      }
      writeOutput(`${error.message} ${error.fix.replace(/`([^`\n]+)`/g, "'$1'")}`);
      process.exitCode = 2;
      return;
    }
    handleCommandError(error, options.json);
  }
}

function emit(data: StatusData, options: StatusOptions, context: StatusRenderContext): void {
  if (options.json) {
    const { payload, found } = options.asset
      ? buildAssetPayload(data, options.asset)
      : { payload: buildOverviewPayload(data), found: true };
    process.stdout.write(`${JSON.stringify(payload, null, context.watch ? undefined : 2)}\n`);
    if (!found) process.exitCode = 1;
    return;
  }
  if (options.asset) {
    renderAssetDetail(data, options.asset, context);
  } else {
    renderOverview(data, context);
  }
}

async function snapshotMode(
  adminUrl: string,
  options: StatusOptions,
  timeoutMs: number,
): Promise<void> {
  const snapshot = await getAdminSnapshot(adminUrl, timeoutMs, options.json);
  const tokens =
    options.json && !options.asset ? await getAdminViewTokens(adminUrl, timeoutMs, true) : {};
  emit({ ...snapshot, ...tokens }, options, { adminUrl, watch: false });
}

async function watchMode(
  adminUrl: string,
  options: StatusOptions,
  timeoutMs: number,
): Promise<void> {
  let stopped = false;
  let interrupted = false;
  const context: StatusRenderContext = { adminUrl, watch: true };
  const stop = (): void => {
    stopped = true;
  };
  const interrupt = (): void => {
    interrupted = true;
    stop();
  };

  process.once("SIGINT", interrupt);
  process.once("SIGTERM", stop);

  try {
    while (!stopped) {
      const data = await getAdminSnapshot(adminUrl, timeoutMs, options.json);
      if (!options.json && process.stdout.isTTY && !isPlain()) {
        process.stdout.write("\x1B[2J\x1B[H");
      }
      emit(data, options, context);

      if (!stopped) {
        await Bun.sleep(STATUS_WATCH_INTERVAL_MS);
      }
    }
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", stop);
  }

  if (!options.json) {
    writeOutput();
    writeOutput(colors.dim("Watch stopped."));
  }
  if (interrupted) process.exitCode = EXIT_CODE_INTERRUPTED;
}
