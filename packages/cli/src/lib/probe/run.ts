import { discoverProbe } from "./discovery.ts";
import {
  abortable,
  aggregateOutcome,
  errorOutcome,
  failure,
  ProbeError,
  pendingResult,
} from "./result.ts";
import {
  type MemberProbeResult,
  PROBE_PROTOCOLS,
  type ProbeProtocol,
  type ProbeRequest,
  type ProbeResult,
} from "./types.ts";

function validate(request: ProbeRequest): ProbeProtocol {
  if (!(PROBE_PROTOCOLS as readonly string[]).includes(request.protocol))
    throw new ProbeError(
      failure("USAGE", 1, "Unknown probe protocol.", `Choose ${PROBE_PROTOCOLS.join(", ")}.`),
    );
  if (
    !request.asset.trim() ||
    request.members.length === 0 ||
    request.members.some((member) => !member.trim())
  )
    throw new ProbeError(
      failure(
        "USAGE",
        1,
        "A probe requires one asset and at least one member.",
        "Pass --asset <id> and repeat --member <name> for each requested member.",
      ),
    );
  for (const [name, value, minimum] of [
    ["samples", request.samples ?? 2, 1],
    ["interval-ms", request.intervalMs ?? 1000, 0],
    ["timeout-ms", request.timeoutMs ?? 15000, 1],
  ] as const) {
    if (
      !Number.isSafeInteger(value) ||
      value < minimum ||
      (name !== "samples" && value > 2147483647)
    )
      throw new ProbeError(
        failure(
          "USAGE",
          1,
          `Invalid --${name}.`,
          `Pass an integer >= ${minimum}${name === "samples" ? "" : " and <= 2147483647"}.`,
        ),
      );
  }
  if (request.adminUrl !== undefined) {
    try {
      const url = new URL(request.adminUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol");
    } catch {
      throw new ProbeError(
        failure("USAGE", 1, "Invalid admin URL.", "Pass --admin-url with a full HTTP(S) URL."),
      );
    }
  }
  return request.protocol as ProbeProtocol;
}

async function loadClient(protocol: ProbeProtocol, signal: AbortSignal) {
  switch (protocol) {
    case "mqtt":
      return (await abortable(import("./mqtt.ts"), signal)).probeMqtt;
    case "modbus":
      return (await abortable(import("./modbus.ts"), signal)).probeModbus;
    case "opcua":
      return (await abortable(import("./opcua.ts"), signal)).probeOpcua;
    case "s7":
      return (await abortable(import("./s7.ts"), signal)).probeS7;
    case "sparkplug":
      return (await abortable(import("./sparkplug.ts"), signal)).probeSparkplug;
    default: {
      const exhaustive: never = protocol;
      return exhaustive;
    }
  }
}

/** One entry point owns validation, authenticated discovery, deadlines and failure ranking. */
export async function runProbe(request: ProbeRequest): Promise<ProbeResult> {
  let endpoint: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const protocol = validate(request);
    const deadline = Date.now() + (request.timeoutMs ?? 15000);
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
    const { context, rejected } = await discoverProbe(
      request,
      protocol,
      deadline,
      controller.signal,
    );
    endpoint = context.endpoint;
    let observed: MemberProbeResult[] = [];
    if (context.selections.length > 0) {
      try {
        const client = await loadClient(protocol, controller.signal);
        observed = await client(context);
      } catch (error) {
        observed = context.selections.map((selection) => ({
          ...pendingResult(selection),
          outcome: errorOutcome(error),
        }));
      }
    }
    const byMember = new Map([...rejected, ...observed].map((result) => [result.member, result]));
    const results = [...new Set(request.members)]
      .map((member) => byMember.get(member))
      .filter((result): result is MemberProbeResult => result !== undefined);
    return { schemaVersion: 1, protocol, endpoint, results, outcome: aggregateOutcome(results) };
  } catch (error) {
    return {
      schemaVersion: 1,
      protocol: request.protocol,
      ...(endpoint ? { endpoint } : {}),
      results: [],
      outcome: errorOutcome(error),
    };
  } finally {
    clearTimeout(timer);
  }
}
