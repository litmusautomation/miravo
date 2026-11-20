import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { ADMIN_URL_OPTION_DESCRIPTION, requestAdminShutdown } from "../lib/admin-client.ts";
import { handleCommandError, TransportError, writeCliWarning } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import {
  describeDetachedPointerMissing,
  describeDetachedPointerStale,
  describeDetachedPointerUnreachable,
  detachedRuntimeAdminUrl,
  isForeignRuntime,
  isPidAlive,
  probeDetachedRuntimeIdentity,
  readDetachedRuntimeOrNull,
  removeDetachedRuntimeIfMatches,
  resolveDetachedCommandTarget,
} from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";
import { writeOutput, writeStatus } from "../logger.ts";

interface StopOptions {
  readonly adminUrl?: string;
  readonly json?: boolean;
  readonly timeout?: number;
}

export function registerStopCommand(program: MiravoCommand): void {
  program
    .command("stop")
    .description("Stop the running factory")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--json", "Machine-readable JSON output")
    .option("--timeout <seconds>", "Shutdown timeout in seconds [default: 10]", parseTimeoutSeconds)
    .examples([
      ["miravo stop", "Stop the factory"],
      ["miravo stop --timeout 30", "Wait up to 30s before force-killing"],
      ["miravo stop --admin-url http://127.0.0.1:8080", "Stop a specific factory"],
    ])
    .action(async (options: StopOptions) => {
      try {
        await stopAction(options);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}

function jsonOut(obj: Record<string, unknown>): void {
  console.log(JSON.stringify(obj, null, 2));
}

async function stopAction(options: StopOptions): Promise<void> {
  const target = await resolveDetachedCommandTarget(
    options.adminUrl !== undefined ? { adminUrl: options.adminUrl } : {},
  );
  const timeoutMs = options.timeout ?? 10_000;

  switch (target.kind) {
    case "configured":
      await stopByAdminUrl(target.adminUrl, timeoutMs, options);
      return;
    case "pointer":
      if (isForeignRuntime(target.runtime)) {
        await stopForeignRuntime(target.runtime, target.adminUrl, timeoutMs, options);
      } else {
        await stopDetachedRuntime(target.runtime, target.adminUrl, timeoutMs, options);
      }
      return;
    case "missing_pointer": {
      const error = describeDetachedPointerMissing();
      if (!options.json) throw error;
      jsonOut({ success: false, message: error.message, error: error.fix });
      process.exitCode = 1;
      return;
    }
    case "stale_pointer": {
      const error = describeDetachedPointerStale({
        adminUrl: target.adminUrl,
        previousStatus: target.previousStatus,
      });
      if (options.json) {
        jsonOut({ success: true, message: error.message, detail: error.fix });
      } else {
        writeCliWarning(error.message, error.fix);
      }
      return;
    }
    case "unreachable_pointer": {
      const error = describeDetachedPointerUnreachable({
        adminUrl: target.adminUrl,
        pid: target.runtime.pid,
        hostname: target.runtime.hostname,
      });
      if (!options.json) throw error;
      jsonOut({ success: false, message: error.message, error: error.fix });
      process.exitCode = 2;
      return;
    }
  }
}

async function stopByAdminUrl(
  adminUrl: string,
  timeoutMs: number,
  options: StopOptions,
): Promise<void> {
  writeHumanStatus(options, `Stopping Miravo at ${adminUrl}...`);
  const runtime = await readDetachedRuntimeOrNull();
  const verifiedRuntime =
    runtime &&
    !isForeignRuntime(runtime) &&
    detachedRuntimeAdminUrl(runtime) === adminUrl &&
    (await probeDetachedRuntimeIdentity(runtime)).status === "verified"
      ? runtime
      : null;
  try {
    await requestAdminShutdown(adminUrl, 2_000, options.json);
  } catch (error) {
    if (verifiedRuntime) {
      writeHumanStatus(
        options,
        `Shutdown request failed. Falling back to PID ${verifiedRuntime.pid}...`,
      );
      return stopDetachedRuntime(verifiedRuntime, adminUrl, timeoutMs, options, false);
    }
    throw error;
  }

  const stopped = verifiedRuntime
    ? await waitForPidToExit(verifiedRuntime.pid, timeoutMs)
    : await waitForAdminToExit(adminUrl, timeoutMs);
  if (!stopped) {
    const msg = `Miravo at ${adminUrl} did not stop within the timeout.`;
    const fix = "Retry with a longer --timeout, or inspect the process manually.";
    if (!options.json) throw new TransportError(msg, fix, "TIMEOUT");
    jsonOut({ success: false, message: msg, error: fix });
    process.exitCode = 2;
    return;
  }

  if (verifiedRuntime) {
    await removeDetachedRuntimeIfMatches(verifiedRuntime);
  }

  const msg = verifiedRuntime
    ? `Miravo at ${adminUrl} stopped.`
    : `Miravo at ${adminUrl} is no longer reachable after shutdown request.`;
  if (options.json) {
    jsonOut({ success: true, message: msg });
  } else {
    writeOutput(msg);
  }
}

async function waitForPidToExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await Bun.sleep(250);
  }

  return !isPidAlive(pid);
}

async function stopDetachedRuntime(
  runtime: {
    readonly pid: number;
    readonly processId: string;
    readonly name?: string | undefined;
  },
  adminUrl: string,
  timeoutMs: number,
  options: StopOptions,
  requestShutdown = true,
): Promise<void> {
  const label = runtime.name ? `factory "${runtime.name}"` : "the background process";
  writeHumanStatus(options, `Stopping ${label} (PID ${runtime.pid})...`);
  let shutdownSent = false;

  if (requestShutdown) {
    try {
      await requestAdminShutdown(adminUrl, 2_000, options.json);
      shutdownSent = true;
    } catch {}
  }

  if (!shutdownSent) {
    writeHumanStatus(
      options,
      `Admin shutdown unavailable. Sending SIGTERM to PID ${runtime.pid}...`,
    );
    try {
      process.kill(runtime.pid, "SIGTERM");
    } catch {}
  }

  if (!(await waitForPidToExit(runtime.pid, timeoutMs))) {
    try {
      process.kill(runtime.pid, "SIGKILL");
    } catch {}
    await Bun.sleep(250);
  }

  if (isPidAlive(runtime.pid)) {
    const msg = "The background process did not exit within the timeout.";
    const fix = "Inspect the process manually, or retry with a longer --timeout.";
    if (!options.json) throw new TransportError(msg, fix, "TIMEOUT");
    jsonOut({ success: false, message: msg, error: fix });
    process.exitCode = 2;
    return;
  }

  await removeDetachedRuntimeIfMatches(runtime);
  const msg = `${label.charAt(0).toUpperCase()}${label.slice(1)} stopped.`;
  if (options.json) {
    jsonOut({ success: true, message: msg });
  } else {
    writeOutput(msg);
  }
}

async function stopForeignRuntime(
  runtime: {
    readonly pid: number;
    readonly hostname?: string | undefined;
    readonly name?: string | undefined;
  },
  adminUrl: string,
  timeoutMs: number,
  options: StopOptions,
): Promise<void> {
  const label = runtime.name ? `factory "${runtime.name}"` : "the factory";
  writeHumanStatus(
    options,
    `Stopping ${label} on host '${runtime.hostname ?? "unknown"}' at ${adminUrl}...`,
  );
  await requestAdminShutdown(adminUrl, 2_000, options.json);

  if (!(await waitForAdminToExit(adminUrl, timeoutMs))) {
    const msg = `Miravo at ${adminUrl} (host '${runtime.hostname ?? "unknown"}') did not stop within the timeout.`;
    const fix = "Retry with a longer --timeout, or stop it on that host.";
    if (!options.json) throw new TransportError(msg, fix, "TIMEOUT");
    jsonOut({ success: false, message: msg, error: fix });
    process.exitCode = 2;
    return;
  }

  const msg = `Miravo at ${adminUrl} on host '${runtime.hostname ?? "unknown"}' is no longer reachable after shutdown request.`;
  if (options.json) {
    jsonOut({ success: true, message: msg });
  } else {
    writeOutput(msg);
  }
}

async function waitForAdminToExit(adminUrl: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let unreachableSince: number | null = null;

  while (Date.now() < deadline) {
    await Bun.sleep(250);
    try {
      await fetch(`${adminUrl}${ADMIN_API_PREFIX}/healthz`, {
        signal: AbortSignal.timeout(1_000),
      });
      unreachableSince = null;
    } catch {
      unreachableSince ??= Date.now();
      if (Date.now() - unreachableSince >= 1_500) {
        return true;
      }
    }
  }

  return false;
}

function writeHumanStatus(options: StopOptions, message: string): void {
  if (!options.json) {
    writeStatus(message);
  }
}
