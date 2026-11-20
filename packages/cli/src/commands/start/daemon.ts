import { closeSync, openSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { resolveMiravoHome } from "@miravo/core";
import { MiravoError } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { colors } from "consola/utils";
import {
  assertNoLiveFactory,
  detachedLogPath,
  isPidAlive,
  removeDetachedRuntimeIfMatches,
  writeDetachedRuntime,
} from "../../lib/detached-runtime.ts";
import { acquireDetachedRuntimeLock } from "../../lib/startup-lock.ts";
import { writeOutput, writeStatus } from "../../logger.ts";
import { DAEMON_PARENT_PID_ENV } from "./daemon-parent-watch.ts";
import type { ConsoleStatus } from "./display.ts";
import { extractPersistenceNotices } from "./persistence-notice.ts";
import { coverageNote, type ProtocolCoverage } from "./protocol-coverage.ts";
import {
  READINESS_PATH_ENV,
  ReadinessSchema,
  STARTUP_BUDGET_ENV,
  STARTUP_TIMEOUT_MS,
  type StartupReadiness,
} from "./readiness.ts";
import { summarizeStartupFailure } from "./startup-failure.ts";

interface DetachOptions {
  readonly factoryName: string;
  readonly templatePath?: string;
  readonly seed: number;
  readonly seedExplicit: boolean;
  readonly adminHost: string;
  readonly adminPort: number;
  readonly mqttPort: number | undefined;
  readonly mqttHost: string | undefined;
  readonly mqttEmbedded: boolean;
  readonly mqttEnabled: boolean;
  readonly sparkplugEndpoint?: string;
  readonly opcuaPort: number | undefined;
  readonly opcuaHost: string | undefined;
  readonly opcuaEnabled: boolean;
  readonly modbusPort: number | undefined;
  readonly modbusHost: string | undefined;
  readonly modbusEnabled: boolean;
  readonly coverage?: ProtocolCoverage;
  readonly console?: ConsoleStatus;
  readonly json?: boolean;
}

export async function detachAction(opts: DetachOptions): Promise<void> {
  const lock = await acquireDetachedRuntimeLock();
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  let committed = false;
  let committingIdentity: { pid: number; processId: string } | undefined;
  let readinessPath: string | undefined;
  let interruptedSignal: NodeJS.Signals | null = null;
  const killChild = (): void => {
    if (!proc || typeof proc.exitCode === "number" || !isPidAlive(proc.pid)) return;
    try {
      proc.kill("SIGKILL");
    } catch {}
  };
  const interrupt = (signal: NodeJS.Signals): void => {
    interruptedSignal = signal;
    if (!committed && !committingIdentity) killChild();
  };
  const onSigint = (): void => interrupt("SIGINT");
  const onSigterm = (): void => interrupt("SIGTERM");
  try {
    await assertNoLiveFactory();
    const processId = crypto.randomUUID();
    readinessPath = join(resolveMiravoHome(), `startup-${processId}.json`);
    const logPath = detachedLogPath();
    await mkdir(dirname(logPath), { recursive: true });
    writeStatus(`Starting factory "${opts.factoryName}" in the background...`);
    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigterm);
    const logFd = openSync(logPath, "w");
    const deadline = performance.now() + STARTUP_TIMEOUT_MS;
    try {
      proc = Bun.spawn({
        cmd: [process.execPath, ...rebuildArgsForDetach(opts)],
        stdin: "ignore",
        stdout: logFd,
        stderr: logFd,
        detached: true,
        env: {
          ...process.env,
          MIRAVO_DAEMON_PROCESS_ID: processId,
          [DAEMON_PARENT_PID_ENV]: String(process.pid),
          [READINESS_PATH_ENV]: readinessPath,
          [STARTUP_BUDGET_ENV]: String(Math.max(1, deadline - performance.now())),
        },
      });
    } finally {
      closeSync(logFd);
    }
    proc.unref();

    const readiness = await pollReadiness(
      proc,
      readinessPath,
      processId,
      deadline,
      () => interruptedSignal !== null,
    );
    if (interruptedSignal) {
      throw new MiravoError(
        `Detached startup interrupted by ${interruptedSignal}.`,
        "Retry 'miravo start -d' when ready.",
      );
    }
    if (readiness?.status === "error") {
      throw new MiravoError(readiness.error.message, readiness.error.hint, readiness.error.code);
    }
    if (!readiness) {
      const failure = summarizeStartupFailure(await readLogText(logPath));
      const exited = typeof proc.exitCode === "number" || !isPidAlive(proc.pid);
      const details = [
        failure.fix,
        failure.also ? `also: ${failure.also}` : undefined,
        failure.tail,
        `Log file: ${logPath}`,
      ]
        .filter((part) => part !== undefined && part.length > 0)
        .join("\n");
      throw new MiravoError(
        exited
          ? `Factory "${opts.factoryName}" exited during startup${failure.cause ? `: ${failure.cause}` : "."}`
          : `Factory "${opts.factoryName}" failed to start within the readiness timeout.`,
        exited ? details : `Check template and port availability.\n${details}`,
      );
    }
    await lock.assertHeld();
    if (!isPidAlive(proc.pid) || typeof proc.exitCode === "number") {
      throw new MiravoError(
        "Factory exited before its runtime pointer could be committed.",
        "Inspect the startup log and retry.",
      );
    }
    const admin = new URL(readiness.adminUrl);
    committingIdentity = { pid: proc.pid, processId };
    await writeDetachedRuntime({
      pid: proc.pid,
      processId,
      adminHost: opts.adminHost,
      adminPort: Number(admin.port),
      startedAt: new Date().toISOString(),
      name: opts.factoryName,
      ...(opts.templatePath ? { templatePath: resolve(opts.templatePath) } : {}),
    });
    if (interruptedSignal || typeof proc.exitCode === "number" || !isPidAlive(proc.pid)) {
      throw new MiravoError(
        "Detached startup interrupted before committing readiness.",
        "Retry 'miravo start -d' when ready.",
      );
    }
    committed = true;
    if (opts.json) process.stdout.write(`${JSON.stringify(readiness)}\n`);
    else printDetachSummary(opts, readiness, extractPersistenceNotices(await readLogText(logPath)));
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    try {
      if (!committed) {
        killChild();
        await proc?.exited;
        if (committingIdentity) await removeDetachedRuntimeIfMatches(committingIdentity, lock);
      }
    } finally {
      try {
        if (readinessPath) {
          await rm(readinessPath, { force: true });
          if (proc) await rm(`${readinessPath}.${proc.pid}.tmp`, { force: true });
        }
      } finally {
        await lock.release();
      }
    }
  }
}

function rebuildArgsForDetach(opts: DetachOptions): string[] {
  const originalArgs = getOriginalArgsForDetach();
  const filtered: string[] = [];
  let hasName = false;
  let hasSeed = false;
  for (const arg of originalArgs) {
    if (arg === "-d" || arg === "--detach" || arg === "--json") continue;
    if (arg === "-n" || arg === "--name" || arg.startsWith("--name=")) hasName = true;
    if (arg === "--seed" || arg.startsWith("--seed=")) hasSeed = true;
    filtered.push(arg);
  }
  if (!hasName) filtered.push("--name", opts.factoryName);
  if (!hasSeed) filtered.push("--seed", String(opts.seed));
  return filtered;
}

function getOriginalArgsForDetach(): string[] {
  const originalArgs = process.argv.slice(1);
  const firstArg = originalArgs[0];
  if (firstArg !== undefined && isCompiledBunVirtualEntrypoint(firstArg))
    return originalArgs.slice(1);
  return originalArgs;
}

function isCompiledBunVirtualEntrypoint(value: string): boolean {
  const normalized = value.replace(/\\/g, "/");
  return (
    normalized.startsWith("/$bunfs/") ||
    normalized.startsWith("/~BUN/root/") ||
    /^[A-Za-z]:\/~BUN\/root\//.test(normalized)
  );
}

async function pollReadiness(
  proc: ReturnType<typeof Bun.spawn>,
  path: string,
  processId: string,
  deadline: number,
  interrupted: () => boolean,
): Promise<StartupReadiness | null> {
  while (performance.now() < deadline) {
    if (interrupted() || typeof proc.exitCode === "number" || !isPidAlive(proc.pid)) return null;
    try {
      const parsed = ReadinessSchema.safeParse(await Bun.file(path).json());
      if (parsed.success && parsed.data.processId === processId && parsed.data.pid === proc.pid) {
        const readiness = parsed.data;
        if (readiness.status === "error") return readiness;
        const response = await fetch(`${readiness.adminUrl}${ADMIN_API_PREFIX}/readyz`, {
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(1_000, Math.ceil(deadline - performance.now()))),
          ),
        });
        const body = (await response.json()) as { processId?: unknown; status?: unknown };
        if (
          response.ok &&
          body.status === "ok" &&
          body.processId === processId &&
          isPidAlive(proc.pid)
        )
          return readiness;
      }
    } catch {}
    await Bun.sleep(Math.max(1, Math.min(100, deadline - performance.now())));
  }
  return null;
}

async function readLogText(path: string): Promise<string> {
  try {
    return await Bun.file(path).text();
  } catch {
    return "";
  }
}

function printDetachSummary(
  opts: DetachOptions,
  ready: StartupReadiness,
  notices: readonly string[],
): void {
  const lines = [
    "Factory started in the background.",
    ...notices,
    "",
    `  Name      ${opts.factoryName}`,
    `  PID       ${ready.pid}`,
    `  Admin     ${ready.adminUrl}`,
  ];
  if (ready.console.url) lines.push(`  Console   ${ready.console.url}`);
  const labels = new Map([
    ["mqtt", "MQTT"],
    ["opcua", "OPC UA"],
    ["modbus", "Modbus"],
    ["s7", "S7"],
    ["sparkplug", "Sparkplug"],
  ]);
  for (const [name, endpoint] of Object.entries(ready.protocols)) {
    const note = coverageNote(opts.coverage?.[name as keyof ProtocolCoverage]);
    lines.push(`  ${(labels.get(name) ?? name).padEnd(10)}${endpoint}${note ? `  ${note}` : ""}`);
  }
  if (ready.console.warning) lines.push("", `  ${ready.console.warning}`);
  lines.push(
    "",
    "  Next",
    `  ${colors.cyan("miravo status")}            Show health and assets`,
    `  ${colors.cyan("miravo logs --tail 50")}    Stream recent events`,
    `  ${colors.cyan("miravo stop")}              Stop the factory`,
  );
  writeOutput(lines.join("\n"));
}
