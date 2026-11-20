import { isIP } from "node:net";
import type { AvailableAdapter } from "@miravo/shared";
import { z } from "zod";
import { getAdminState, getManifest } from "../admin-client.ts";
import { TransportError } from "../cli-errors.ts";
import { resolveRuntimeAdminUrl } from "../detached-runtime.ts";
import { abortable, deadlineOutcome, failure, ProbeError, remainingMs } from "./result.ts";
import type {
  MemberProbeResult,
  ProbeConnection,
  ProbeContext,
  ProbeProtocol,
  ProbeRequest,
  ProbeSelection,
} from "./types.ts";

function isLoopback(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    (isIP(normalized) === 4 && normalized.startsWith("127."))
  );
}

function unsupported(): never {
  throw new ProbeError(
    failure(
      "UNSUPPORTED_PROBE_TARGET",
      1,
      "Only Miravo-managed loopback listeners without credentials or unsupported security can be probed.",
      "Use an application protocol client with the target's credentials/security configuration; this CLI has not verified that target.",
    ),
  );
}

function resolveEndpoint(
  adapter: AvailableAdapter,
  protocol: ProbeProtocol,
): { endpoint: string; host: string; port: number } {
  const config = adapter.config;
  if (
    config["credentialsConfigured"] ||
    config["username"] ||
    config["password"] ||
    config["external"]
  )
    unsupported();
  if ((protocol === "mqtt" || protocol === "sparkplug") && config["embedded"] !== true)
    unsupported();
  if (protocol === "opcua" && config["security"] !== "none") unsupported();
  if (typeof config["host"] === "string" && !isLoopback(config["host"])) unsupported();
  let url: URL;
  try {
    url = new URL(adapter.endpoint ?? "");
  } catch {
    unsupported();
  }
  const scheme =
    protocol === "sparkplug" ? "mqtt:" : protocol === "opcua" ? "opc.tcp:" : `${protocol}:`;
  if (
    url.protocol !== scheme ||
    !isLoopback(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    unsupported();
  const port = adapter.boundPort ?? Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) unsupported();
  url.port = String(port);
  return { endpoint: url.toString(), host: url.hostname.replace(/^\[|\]$/g, ""), port };
}

function typedConfig(protocol: ProbeProtocol, config: Record<string, unknown>): ProbeConnection {
  switch (protocol) {
    case "mqtt":
      return {
        protocol,
        config: { embedded: true, payload: config["payload"] === "plain" ? "plain" : "envelope" },
      };
    case "modbus":
      return { protocol, config: { unitId: 1 } };
    case "opcua":
      return { protocol, config: { security: "none" } };
    case "s7":
      return { protocol, config: { rack: 0, slot: 2 } };
    case "sparkplug": {
      const parsed = z
        .object({ groupId: z.string().min(1), edgeNodeId: z.string().min(1) })
        .safeParse(config);
      if (!parsed.success) unsupported();
      return { protocol, config: { embedded: true, ...parsed.data } };
    }
    default: {
      const exhaustive: never = protocol;
      return exhaustive;
    }
  }
}

interface ProbeDiscovery {
  readonly context: ProbeContext;
  readonly rejected: MemberProbeResult[];
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function isDeadlineExpiry(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    isAbortError(error) ||
    (error instanceof TransportError && error.context === "TIMEOUT")
  );
}

export async function discoverProbe(
  request: ProbeRequest,
  protocol: ProbeProtocol,
  deadline: number,
  signal: AbortSignal,
): Promise<ProbeDiscovery> {
  let adminUrl: string;
  try {
    adminUrl = await abortable(resolveRuntimeAdminUrl(request.adminUrl, signal), signal);
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    if (isDeadlineExpiry(error, signal)) throw new ProbeError(deadlineOutcome());
    throw new ProbeError(
      failure(
        "CONNECTION_FAILED",
        2,
        "No reachable factory admin target was resolved.",
        "Start a factory, pass --admin-url or set MIRAVO_ADMIN_URL.",
      ),
    );
  }
  let hostname: string;
  try {
    hostname = new URL(adminUrl).hostname;
  } catch {
    if (signal.aborted) throw new ProbeError(deadlineOutcome());
    throw new ProbeError(
      failure(
        "CONNECTION_FAILED",
        2,
        "Invalid admin URL resolved from the factory target.",
        "Check --admin-url, MIRAVO_ADMIN_URL, or the MIRAVO_HOME 'detached.json' pointer; it must be a valid HTTP(S) loopback URL.",
      ),
    );
  }
  if (!isLoopback(hostname)) unsupported();
  let state: Awaited<ReturnType<typeof getAdminState>>;
  let manifest: Awaited<ReturnType<typeof getManifest>>;
  try {
    state = await abortable(getAdminState(adminUrl, remainingMs(deadline), true), signal);
    manifest = await abortable(getManifest(adminUrl, remainingMs(deadline), true), signal);
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    if (isDeadlineExpiry(error, signal)) throw new ProbeError(deadlineOutcome());
    throw new ProbeError(
      failure(
        "CONNECTION_FAILED",
        2,
        "Authenticated runtime discovery failed.",
        "Check --admin-url, MIRAVO_ADMIN_PASSWORD and factory readiness; retry within --timeout-ms.",
      ),
    );
  }
  const adapter = state.availableAdapters?.find((entry) => entry.name === protocol);
  if (!adapter?.enabled || adapter.pending)
    throw new ProbeError(
      failure(
        "ADAPTER_UNAVAILABLE",
        3,
        `The ${protocol} adapter is missing, disabled or still changing.`,
        "Enable the requested adapter and wait for readiness, then retry.",
      ),
    );
  const endpoint = resolveEndpoint(adapter, protocol);
  const selections: ProbeSelection[] = [];
  const rejected: MemberProbeResult[] = [];
  for (const member of new Set(request.members)) {
    const tag = manifest.tags.find(
      (candidate) => candidate.asset === request.asset && candidate.member === member,
    );
    const address = tag?.protocols[protocol];
    if (!tag || !address) {
      rejected.push({
        asset: request.asset,
        member,
        address: {},
        observations: [],
        outcome: failure(
          !tag
            ? "MEMBER_NOT_FOUND"
            : protocol === "mqtt"
              ? "MEMBER_NOT_PUBLISHED"
              : "INVALID_COVERAGE",
          3,
          `No ${protocol} coverage for ${request.asset}/${member}.`,
          "Select a declared member with actual coverage in 'miravo adapter inspect --json'.",
        ),
      });
    } else selections.push({ tag, address });
  }
  const base = {
    ...endpoint,
    selections,
    samples: request.samples ?? 2,
    intervalMs: request.intervalMs ?? 1000,
    deadline,
    signal,
  };
  const resolved = typedConfig(protocol, adapter.config);
  const context: ProbeContext = { ...base, ...resolved };
  return { context, rejected };
}
