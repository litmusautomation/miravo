import "@miravo/opcua/hostname-compat";
import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isScalarCompatibleWithDataType } from "@miravo/shared";
import type { OPCUACertificateManager } from "node-opcua-certificate-manager";
import type { ClientSession, OPCUAClient } from "node-opcua-client";
import { type OpcuaRequest, OpcuaRequestSchema, type OpcuaWorkerEvent } from "./opcua-messages.ts";
import {
  abortable,
  deadlineOutcome,
  failure,
  ProbeError,
  remainingMs,
  sampleDelay,
  VERIFIED,
} from "./result.ts";
import type { MemberProbeResult, ProbeObservation } from "./types.ts";

async function readOpcua(
  request: OpcuaRequest,
  signal: AbortSignal,
  send: (message: OpcuaWorkerEvent) => void,
): Promise<MemberProbeResult[]> {
  const results: MemberProbeResult[] = request.members.map((member) => ({
    asset: member.asset,
    member: member.member,
    address: { nodeId: member.nodeId },
    observations: [],
    outcome: failure(
      "INSUFFICIENT_OBSERVATIONS",
      2,
      "Not enough actual OPC UA reads received.",
      "Increase --timeout-ms or reduce --samples.",
    ),
  }));
  let client: OPCUAClient | undefined;
  let manager: OPCUACertificateManager | undefined;
  let session: ClientSession | undefined;
  let phase: "initialize" | "connect" | "read" = "initialize";
  let disconnecting: Promise<void> | undefined;
  let closingSession: Promise<void> | undefined;
  const closeSession = () => {
    closingSession ??= session?.close() ?? Promise.resolve();
    return closingSession;
  };
  const disconnect = () => {
    disconnecting ??= client?.disconnect() ?? Promise.resolve();
    return disconnecting;
  };
  const onAbort = () => {
    if (session) void closeSession().catch(() => {});
    if (phase !== "initialize") void disconnect().catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const [opcua, certificates] = await Promise.all([
      import("node-opcua-client"),
      import("node-opcua-certificate-manager"),
    ]);
    remainingMs(request.deadline);
    if (signal.aborted) throw new ProbeError(deadlineOutcome());
    manager = new certificates.OPCUACertificateManager({
      rootFolder: request.directory,
      keySize: 2048,
      automaticallyAcceptUnknownCertificate: true,
      disableFileWatchers: true,
    });
    const applicationUri = "urn:miravo:probe";
    const certificateFile = join(manager.rootDir, "own", "certs", "probe.pem");
    client = opcua.OPCUAClient.create({
      applicationName: "MiravoProbe",
      applicationUri,
      certificateFile,
      clientCertificateManager: manager,
      endpointMustExist: false,
      securityMode: opcua.MessageSecurityMode.None,
      securityPolicy: opcua.SecurityPolicy.None,
      connectionStrategy: { maxRetry: 0 },
      keepSessionAlive: false,
      keepPendingSessionsOnDisconnect: true,
      transportTimeout: remainingMs(request.deadline),
      defaultTransactionTimeout: remainingMs(request.deadline),
      requestedSessionTimeout: 10000,
    });
    // These SDK operations have no cancellation API. They use WebCrypto and
    // in-process filesystem writes (not OpenSSL subprocesses). Normally the
    // parent owns hard-stop cleanup. If IPC is lost, settle these writes before
    // the worker removes its owned PKI instead.
    await manager.initialize();
    if (signal.aborted) throw new ProbeError(deadlineOutcome());
    await manager.createSelfSignedCertificate({
      applicationUri,
      subject: "/CN=MiravoProbe",
      dns: [hostname()],
      startDate: new Date(),
      validity: 365,
      outputFile: certificateFile,
    });
    remainingMs(request.deadline);
    if (signal.aborted) throw new ProbeError(deadlineOutcome());
    phase = "connect";
    await abortable(client.connect(request.endpoint), signal);
    if (signal.aborted) throw new ProbeError(deadlineOutcome());
    session = await abortable(client.createSession(), signal);
    phase = "read";
    for (let sample = 0; sample < request.samples; sample++) {
      const active = request.members.flatMap((member, index) => {
        const result = results[index];
        return result?.outcome.code === "INSUFFICIENT_OBSERVATIONS"
          ? [{ result, index, member }]
          : [];
      });
      if (!active.length) break;
      if (sample > 0) await sampleDelay({ intervalMs: request.intervalMs, signal });
      remainingMs(request.deadline);
      if (signal.aborted) throw new ProbeError(deadlineOutcome());
      // ClientSession.read uses maxAge 0 and returns both source/server timestamps.
      const values = await abortable(
        session.read(
          active.map(({ member }) => ({
            nodeId: member.nodeId,
            attributeId: opcua.AttributeIds.Value,
          })),
          0,
        ),
        signal,
      );
      const receivedAt = new Date().toISOString();
      for (const [position, { result, index, member }] of active.entries()) {
        const dataType = member.dataType;
        const data = values[position];
        const value: unknown = data?.value.value;
        if (
          !data?.statusCode.isGood() ||
          data.value.arrayType !== opcua.VariantArrayType.Scalar ||
          data.value.dataType !== opcua.DataType[dataType] ||
          (typeof value !== "number" && typeof value !== "boolean" && typeof value !== "string") ||
          !isScalarCompatibleWithDataType(value, dataType)
        ) {
          result.outcome = failure(
            "INVALID_PROTOCOL_RESPONSE",
            2,
            `OPC UA node returned ${data?.statusCode.toString() ?? "no DataValue"} or an incompatible scalar type.`,
            "Check the nodeId, declared type and node status with an OPC UA application client.",
          );
          send({ kind: "member", index, outcome: result.outcome });
          continue;
        }
        const timestamp = data.sourceTimestamp ?? data.serverTimestamp;
        const observation: ProbeObservation = {
          value,
          receivedAt,
          sourceKind: "read",
          quality: data.statusCode.toString(),
          ...(timestamp ? { protocolTimestamp: timestamp.toISOString() } : {}),
          ...(data.serverTimestamp ? { serverTimestamp: data.serverTimestamp.toISOString() } : {}),
        };
        result.observations.push(observation);
        if (result.observations.length === request.samples) result.outcome = VERIFIED;
        send({ kind: "member", index, observation, outcome: result.outcome });
      }
    }
  } catch (error) {
    const outcome =
      error instanceof ProbeError
        ? error.outcome
        : failure(
            phase === "initialize"
              ? "INTERNAL_ERROR"
              : phase === "connect"
                ? "CONNECTION_FAILED"
                : "INVALID_PROTOCOL_RESPONSE",
            phase === "initialize" ? 4 : 2,
            phase === "initialize"
              ? "Could not initialize the probe's temporary OPC UA PKI."
              : phase === "connect"
                ? "Could not establish an anonymous security-none OPC UA session."
                : "OPC UA read failed.",
            phase === "initialize"
              ? "Set MIRAVO_HOME to a writable local directory and retry."
              : "Check the actual listener endpoint, node mapping and readiness with an OPC UA application client.",
          );
    for (const [index, result] of results.entries())
      if (result.outcome.code === "INSUFFICIENT_OBSERVATIONS") {
        result.outcome = outcome;
        send({ kind: "member", index, outcome });
      }
  } finally {
    signal.removeEventListener("abort", onAbort);
    try {
      if (session) await closeSession();
    } finally {
      try {
        await disconnect();
      } finally {
        await manager?.dispose();
      }
    }
  }
  return results;
}

async function ownedPkiCleanup(directory: string): Promise<() => Promise<void>> {
  if (!isAbsolute(directory) || !/^probe-opcua-[A-Za-z0-9]{6}$/.test(basename(directory)))
    throw new Error("Expected the parent's owned probe-opcua-* directory.");
  const original = await lstat(directory);
  if (
    !original.isDirectory() ||
    (await realpath(directory)) !== (await realpath(process.cwd())) ||
    (await readdir(directory)).length !== 0
  )
    throw new Error("Expected an empty, non-symlink PKI working directory.");
  return async () => {
    const current = await lstat(directory);
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino)
      throw new Error("PKI directory identity changed; refusing cleanup.");
    // Windows holds the working directory open until we leave it.
    process.chdir(dirname(directory));
    await rm(directory, { recursive: true, force: true });
  };
}

/** Private CLI route. No SDK import until an IPC parent supplies a valid request. */
export async function runOpcuaWorker(): Promise<number> {
  if (!process.send) {
    process.stderr.write(
      "OPC UA worker requires an owned IPC parent. Run 'miravo probe opcua' instead.\n",
    );
    return 4;
  }
  const controller = new AbortController();
  let accept: (message: unknown) => void = () => {};
  const input = new Promise<unknown>((resolve) => {
    accept = resolve;
  });
  let acknowledge = () => {};
  const acknowledged = new Promise<void>((resolve) => {
    acknowledge = resolve;
  });
  let parentLost = false;
  const onDisconnect = () => {
    parentLost = true;
    controller.abort();
    accept(undefined);
    acknowledge();
  };
  const onMessage = (message: unknown) => {
    if (typeof message !== "object" || !message) return;
    if ("kind" in message && message.kind === "cancel") controller.abort();
    else if ("kind" in message && message.kind === "ack") acknowledge();
    else accept(message);
  };
  process.once("disconnect", onDisconnect);
  process.on("message", onMessage);
  controller.signal.addEventListener("abort", acknowledge, { once: true });
  const send = (message: OpcuaWorkerEvent) => {
    if (parentLost) return;
    if (!process.connected) {
      onDisconnect();
      return;
    }
    try {
      process.send?.(message, (error: Error | null) => {
        if (error) onDisconnect();
      });
    } catch {
      onDisconnect();
    }
  };
  let cleanup: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    send({ kind: "ready" });
    const raw = await input;
    if (parentLost) return 2;
    const request = OpcuaRequestSchema.parse(raw);
    cleanup = await ownedPkiCleanup(request.directory);
    if (parentLost) return 2;
    timer = setTimeout(() => controller.abort(), Math.max(1, request.deadline - Date.now()));
    const results = await readOpcua(request, controller.signal, send);
    send({ kind: "final", results });
    await acknowledged;
    return controller.signal.aborted ? 2 : 0;
  } finally {
    clearTimeout(timer);
    try {
      // readOpcua has settled noncancellable PKI writes and disposed the SDK.
      // Normal timeout/signal cleanup is still owned by the living parent.
      if (parentLost) await cleanup?.();
    } finally {
      process.removeListener("disconnect", onDisconnect);
      process.removeListener("message", onMessage);
      controller.signal.removeEventListener("abort", acknowledge);
    }
  }
}
