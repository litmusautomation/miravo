import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveMiravoHome } from "@miravo/core";
import {
  OPCUA_WORKER_ARG,
  OpcuaEventSchema,
  OpcuaMemberSchema,
  type OpcuaRequest,
  OpcuaRequestSchema,
  supportedOpcuaTarget,
} from "./opcua-messages.ts";
import { deadlineOutcome, failure, ProbeError, pendingResult, remainingMs } from "./result.ts";
import type { MemberProbeResult, ProbeClient, ProbeOutcome } from "./types.ts";

function workerCommand(): string[] {
  // Same Bun virtual-root detection as detached startup, but source tests may
  // have bun:test as Bun.main: use the actual CLI entry, never the caller's argv.
  const main = Bun.main.replace(/\\/g, "/");
  const compiled =
    main.startsWith("/$bunfs/") ||
    main.startsWith("/~BUN/root/") ||
    /^[A-Za-z]:\/~BUN\/root\//.test(main);
  return compiled
    ? [process.execPath, OPCUA_WORKER_ARG]
    : [
        process.execPath,
        "--no-env-file",
        fileURLToPath(new URL("../../index.ts", import.meta.url)),
        OPCUA_WORKER_ARG,
      ];
}

// Do not inherit admin credentials, .env configuration, NODE_OPTIONS or SDK
// debug/preload settings. The working directory is the parent's empty PKI dir.
function workerEnvironment(miravoHome: string): Record<string, string> {
  const env: Record<string, string> = { NO_COLOR: "1" };
  for (const name of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"]) {
    const value = Bun.env[name];
    if (value !== undefined) env[name] = value;
  }
  // The SDK's env-paths calls os.homedir() at import time, which fails when
  // the environment has no HOME and the uid has no passwd entry (e.g. a
  // musl container run as an arbitrary user). Guarantee a determinable HOME:
  // inherit the parent's when present, otherwise use MIRAVO_HOME, which the
  // parent has already created writable. The fallback must not be the PKI
  // directory: Bun writes its cache into HOME before the worker checks that
  // the PKI directory is empty.
  env["HOME"] = Bun.env["HOME"] ?? miravoHome;
  return env;
}

async function diagnostics(stream: ReadableStream<Uint8Array>): Promise<string> {
  let text = "";
  for await (const chunk of stream) {
    if (text.length < 2048) text = (text + Buffer.from(chunk).toString("utf8")).slice(0, 2048);
  }
  return text;
}

function removeInterruptHandler(signal: "SIGINT" | "SIGTERM", handler: () => void): void {
  // Bun's signal removeListener can corrupt dispatch. Preserve the CURRENT raw
  // listeners, including ones added by callers during the probe, not a snapshot.
  const keep = process.rawListeners(signal).filter((listener) => listener !== handler);
  process.removeAllListeners(signal);
  for (const listener of keep) process.on(signal, listener as (...args: unknown[]) => void);
}

async function collectWorker(
  request: OpcuaRequest,
  results: MemberProbeResult[],
  signal: AbortSignal,
  miravoHome: string,
): Promise<void> {
  let stopped: ProbeOutcome | undefined;
  let requested = false;
  let finalReceived = false;
  let forceTimer: ReturnType<typeof setTimeout> | undefined;
  const child = Bun.spawn({
    cmd: workerCommand(),
    cwd: request.directory,
    env: workerEnvironment(miravoHome),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    serialization: "json",
    ipc(raw: unknown) {
      const parsed = OpcuaEventSchema.safeParse(raw);
      if (!parsed.success) {
        stop(
          failure(
            "INTERNAL_ERROR",
            4,
            "OPC UA worker returned an invalid IPC message.",
            "Reinstall a matching CLI version and retry.",
          ),
        );
        return;
      }
      const message = parsed.data;
      switch (message.kind) {
        case "ready":
          if (stopped) return;
          if (requested) {
            stop(
              failure(
                "INTERNAL_ERROR",
                4,
                "OPC UA worker restarted unexpectedly.",
                "Retry with a matching CLI version.",
              ),
            );
            return;
          }
          requested = true;
          send(request);
          break;
        case "member": {
          const result = results[message.index];
          if (
            !requested ||
            finalReceived ||
            !result ||
            result.observations.length >= request.samples
          ) {
            stop(
              failure(
                "INTERNAL_ERROR",
                4,
                "OPC UA worker returned an unexpected member update.",
                "Retry with a matching CLI version.",
              ),
            );
            return;
          }
          if (message.observation) result.observations.push(message.observation);
          result.outcome = message.outcome;
          break;
        }
        case "final":
          if (
            !requested ||
            finalReceived ||
            message.results.length !== results.length ||
            message.results.some((result, index) => {
              const member = request.members[index];
              return (
                !member ||
                result.asset !== member.asset ||
                result.member !== member.member ||
                result.address.nodeId !== member.nodeId ||
                result.observations.length > request.samples ||
                result.observations.length < (results[index]?.observations.length ?? 0)
              );
            })
          ) {
            stop(
              failure(
                "INTERNAL_ERROR",
                4,
                "OPC UA worker returned mismatched final results.",
                "Retry with a matching CLI version.",
              ),
            );
            return;
          }
          for (const [index, result] of message.results.entries()) {
            const target = results[index];
            if (!target) continue;
            target.observations.length = 0;
            for (const observation of result.observations) target.observations.push(observation);
            target.outcome = result.outcome;
          }
          finalReceived = true;
          send({ kind: "ack" });
          break;
        default: {
          const exhaustive: never = message;
          return exhaustive;
        }
      }
    },
  });
  const logs = Promise.all([diagnostics(child.stdout), diagnostics(child.stderr)]);
  function send(message: OpcuaRequest | { kind: "ack" }) {
    try {
      child.send(message);
    } catch {
      stop(
        failure(
          "INTERNAL_ERROR",
          4,
          "OPC UA worker IPC closed unexpectedly.",
          "Check listener readiness and retry the probe.",
        ),
      );
    }
  }
  function stop(outcome: ProbeOutcome) {
    if (stopped) {
      if (outcome.exitCode > stopped.exitCode) stopped = outcome;
      return;
    }
    stopped = outcome;
    try {
      child.send({ kind: "cancel" });
    } catch {}
    // Give a connected worker a short opportunity to send CloseSession. PKI
    // cannot be cancelled: SIGKILL, not an SDK signal handler, is the hard stop.
    forceTimer = setTimeout(
      () => {
        if (child.exitCode === null) child.kill("SIGKILL");
      },
      Math.max(0, Math.min(40, request.deadline - Date.now() - 30)),
    );
  }
  const onAbort = () =>
    stop(signal.reason instanceof ProbeError ? signal.reason.outcome : deadlineOutcome());
  signal.addEventListener("abort", onAbort, { once: true });
  const reserve = Math.min(100, Math.max(1, Math.floor((request.deadline - Date.now()) / 5)));
  const timer = setTimeout(
    () =>
      stop(
        failure(
          "DEADLINE_EXCEEDED",
          2,
          "OPC UA sampling budget ended; remaining wall time is reserved for worker teardown.",
          "Increase --timeout-ms or reduce --samples.",
        ),
      ),
    Math.max(0, request.deadline - Date.now() - reserve),
  );
  let logText: string[] = [];
  try {
    if (signal.aborted) onAbort();
    await child.exited;
  } finally {
    clearTimeout(timer);
    clearTimeout(forceTimer);
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    logText = await logs;
    signal.removeEventListener("abort", onAbort);
  }
  if (!stopped && (!finalReceived || child.exitCode !== 0)) {
    stopped = failure(
      "INTERNAL_ERROR",
      4,
      "OPC UA worker exited before completing its result and cleanup.",
      "Check the listener and MIRAVO_HOME permissions; retry with a matching CLI version.",
    );
    const text = logText.join("\n").trim();
    if (text) process.stderr.write(`OPC UA worker diagnostics (bounded):\n${text}\n`);
  }
  if (stopped) {
    const teardownPreservesVerified =
      finalReceived &&
      (stopped.code === "DEADLINE_EXCEEDED" || stopped.code === "CONNECTION_FAILED") &&
      (child.exitCode === 0 || child.exitCode === 2);
    for (const result of results) {
      if (
        result.outcome.code === "INSUFFICIENT_OBSERVATIONS" ||
        result.outcome.code === "DEADLINE_EXCEEDED" ||
        (result.outcome.code === "VERIFIED" && !teardownPreservesVerified)
      )
        result.outcome = stopped;
    }
  }
}

export const probeOpcua: ProbeClient = async (context) => {
  if (context.protocol !== "opcua") throw new Error("OPC UA client requires opcua context");
  const results = context.selections.map(pendingResult);
  if (!supportedOpcuaTarget({ ...context, security: context.config.security })) {
    for (const result of results)
      result.outcome = failure(
        "UNSUPPORTED_PROBE_TARGET",
        1,
        "Only managed loopback anonymous security-none OPC UA listeners can be probed.",
        "Verify other targets using an OPC UA application client with the required credentials/security.",
      );
    return results;
  }
  const members: OpcuaRequest["members"] = [];
  const valid: MemberProbeResult[] = [];
  for (const [index, selection] of context.selections.entries()) {
    const result = results[index];
    if (!result) continue;
    const member = OpcuaMemberSchema.safeParse({
      asset: selection.tag.asset,
      member: selection.tag.member,
      dataType: selection.tag.dataType,
      nodeId: selection.address["nodeId"],
    });
    if (!member.success)
      result.outcome = failure(
        "INVALID_COVERAGE",
        3,
        "Member has no compatible OPC UA node mapping.",
        "Inspect the current manifest and select a declared scalar with its exact nodeId.",
      );
    else {
      members.push(member.data);
      valid.push(result);
    }
  }
  if (!members.length) return results;
  let directory: string | undefined;
  const controller = new AbortController();
  const onAbort = () => controller.abort(new ProbeError(deadlineOutcome()));
  const onInterrupt = () =>
    controller.abort(
      new ProbeError(
        failure("CONNECTION_FAILED", 2, "OPC UA probe interrupted.", "Retry the probe when ready."),
      ),
    );
  context.signal.addEventListener("abort", onAbort, { once: true });
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);
  if (context.signal.aborted) onAbort();
  try {
    remainingMs(context.deadline);
    if (controller.signal.aborted) throw controller.signal.reason;
    const home = resolveMiravoHome();
    await mkdir(home, { recursive: true });
    directory = await mkdtemp(join(home, "probe-opcua-"));
    remainingMs(context.deadline);
    if (controller.signal.aborted) throw controller.signal.reason;
    const request = OpcuaRequestSchema.parse({
      endpoint: context.endpoint,
      host: context.host,
      port: context.port,
      security: "none",
      samples: context.samples,
      intervalMs: context.intervalMs,
      deadline: context.deadline,
      directory,
      members,
    });
    await collectWorker(request, valid, controller.signal, home);
  } catch (error) {
    const outcome =
      error instanceof ProbeError
        ? error.outcome
        : failure(
            "INTERNAL_ERROR",
            4,
            "Could not prepare or run the owned OPC UA worker.",
            "Set MIRAVO_HOME to a writable local directory and use a matching CLI installation.",
          );
    for (const result of valid)
      if (result.outcome.code === "INSUFFICIENT_OBSERVATIONS") result.outcome = outcome;
  } finally {
    if (directory)
      try {
        await rm(directory, { recursive: true, force: true });
      } catch {
        for (const result of valid)
          result.outcome = failure(
            "INTERNAL_ERROR",
            4,
            "Could not remove the probe's owned OPC UA PKI directory.",
            `Check MIRAVO_HOME permissions and remove only '${directory}' before retrying.`,
          );
      }
    context.signal.removeEventListener("abort", onAbort);
    removeInterruptHandler("SIGINT", onInterrupt);
    removeInterruptHandler("SIGTERM", onInterrupt);
  }
  return results;
};
