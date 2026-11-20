import {
  isScalarCompatibleWithDataType,
  type MemberDataType,
  MemberDataTypeSchema,
  type MemberScalar,
} from "@miravo/shared";
import { decodePayload, type SparkplugMetric, type SparkplugPayload } from "@miravo/sparkplug";
import {
  abortable,
  deadlineOutcome,
  failure,
  pendingResult,
  remainingMs,
  VERIFIED,
} from "./result.ts";
import type { MemberProbeResult, ProbeClient, ProbeObservation } from "./types.ts";

const DATATYPES: Record<MemberDataType, number> = {
  Int32: 3,
  UInt16: 6,
  UInt32: 7,
  Float: 9,
  Double: 10,
  Boolean: 11,
  String: 12,
};
const BIRTH_MISSING = failure(
  "BIRTH_NOT_OBSERVED",
  2,
  "Matching node and device births have not been observed for the current session.",
  "With task authorization, arrange a publisher reconnect or primary-host offline/online transition while a new probe is subscribed. This interrupts publication and emits fresh births; the probe never requests rebirth or changes publisher state.",
);
const INSUFFICIENT = failure(
  "INSUFFICIENT_OBSERVATIONS",
  2,
  "Not enough relevant Sparkplug publications arrived; constant metrics may only appear in birth.",
  "Increase --timeout-ms or explicitly use --samples 1 for a constant metric when its birth is observed. Retained observations may be old; unchanged values do not prove causal behavior.",
);
const INVALID_RESPONSE = failure(
  "INVALID_PROTOCOL_RESPONSE",
  2,
  "Sparkplug publication does not match its birth certificate or declared member type.",
  "Check birth/session ordering, metric aliases and datatypes with an application Sparkplug client.",
);

interface Target {
  readonly result: MemberProbeResult;
  readonly metric: string;
  readonly type: MemberDataType;
  retainedSeen: boolean;
}
interface Device {
  readonly targets: Target[];
  readonly definitions: Map<string, number>;
  readonly aliases: Map<number, string>;
  born: boolean;
}

function metricValue(metric: SparkplugMetric, type: MemberDataType): MemberScalar {
  if (metric.isNull || (metric.datatype !== undefined && metric.datatype !== DATATYPES[type]))
    throw new Error("Sparkplug metric type mismatch");
  const values = [
    metric.intValue,
    metric.longValue,
    metric.floatValue,
    metric.doubleValue,
    metric.booleanValue,
    metric.stringValue,
  ].filter((value) => value !== undefined);
  if (values.length !== 1) throw new Error("Expected one Sparkplug scalar value");
  let value: MemberScalar | undefined;
  switch (type) {
    case "Int32":
      value = metric.intValue === undefined ? undefined : metric.intValue | 0;
      break;
    case "UInt16":
    case "UInt32":
      value = metric.intValue;
      break;
    case "Float":
      value = metric.floatValue;
      break;
    case "Double":
      value = metric.doubleValue;
      break;
    case "Boolean":
      value = metric.booleanValue;
      break;
    case "String":
      value = metric.stringValue;
      break;
    default: {
      const exhaustive: never = type;
      return exhaustive;
    }
  }
  if (value === undefined || !isScalarCompatibleWithDataType(value, type))
    throw new Error("Invalid Sparkplug scalar value");
  return value;
}

function observe(
  target: Target,
  metric: SparkplugMetric,
  payload: SparkplugPayload,
  retained: boolean,
  birth: boolean,
): ProbeObservation {
  const qualityIndex = metric.properties?.keys.indexOf("Quality") ?? -1;
  const quality = metric.properties?.values[qualityIndex]?.intValue;
  const protocolTimestamp = metric.timestamp ?? payload.timestamp;
  return {
    value: metricValue(metric, target.type),
    receivedAt: new Date().toISOString(),
    sourceKind: retained ? "retained" : birth ? "birth" : "data",
    ...(protocolTimestamp === undefined ? {} : { protocolTimestamp }),
    ...(quality === undefined ? {} : { quality }),
  };
}

function resetDevice(device: Device): void {
  device.born = false;
  device.aliases.clear();
  device.definitions.clear();
  for (const { result } of device.targets)
    if (result.outcome.code === "INSUFFICIENT_OBSERVATIONS") result.outcome = BIRTH_MISSING;
}

function birthDefinitions(device: Device, metrics: readonly SparkplugMetric[]): void {
  device.aliases.clear();
  device.definitions.clear();
  for (const metric of metrics) {
    if (!metric.name || metric.datatype === undefined || device.definitions.has(metric.name))
      throw new Error("Invalid Sparkplug birth definition");
    device.definitions.set(metric.name, metric.datatype);
    if (metric.alias !== undefined) {
      if (
        !Number.isSafeInteger(metric.alias) ||
        metric.alias < 0 ||
        device.aliases.has(metric.alias)
      )
        throw new Error("Invalid Sparkplug birth alias");
      device.aliases.set(metric.alias, metric.name);
    }
  }
  device.born = true;
}

/** Subscribe-only: all evidence is received from MQTT, never runtime member values. */
export const probeSparkplug: ProbeClient = async (context) => {
  if (context.protocol !== "sparkplug")
    throw new Error("Sparkplug client requires sparkplug context");
  const { groupId, edgeNodeId } = context.config;
  const segment = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    !/[/+#\0]/u.test(value) &&
    value.isWellFormed();
  const results = context.selections.map(pendingResult);
  const devices = new Map<string, Device>();
  for (const [index, selection] of context.selections.entries()) {
    const result = results[index];
    if (!result) continue;
    const { deviceId, metric, topic } = selection.address;
    const type = MemberDataTypeSchema.safeParse(selection.tag.dataType);
    if (
      !segment(groupId) ||
      !segment(edgeNodeId) ||
      !segment(deviceId) ||
      deviceId !== selection.tag.asset ||
      typeof metric !== "string" ||
      !metric ||
      !metric.isWellFormed() ||
      metric.includes("\0") ||
      !type.success ||
      topic !== `spBv1.0/${groupId}/DDATA/${edgeNodeId}/${deviceId}`
    ) {
      result.outcome = failure(
        "INVALID_COVERAGE",
        3,
        "Sparkplug member has no matching concrete topic, device, metric and scalar type.",
        "Select a member with Sparkplug coverage in the live manifest and matching adapter configuration.",
      );
      continue;
    }
    const device: Device = devices.get(deviceId) ?? {
      targets: [],
      definitions: new Map(),
      aliases: new Map(),
      born: false,
    };
    result.outcome = BIRTH_MISSING;
    device.targets.push({ result, metric, type: type.data, retainedSeen: false });
    devices.set(deviceId, device);
  }
  if (!devices.size) return results;
  const [{ connect }, { brokerEndpointOptions }] = await abortable(
    Promise.all([import("mqtt"), import("@miravo/mqtt")]),
    context.signal,
  );
  const client = connect({
    ...brokerEndpointOptions(context.endpoint),
    reconnectPeriod: 0,
    connectTimeout: remainingMs(context.deadline),
    manualConnect: true,
    clean: true,
  });
  const pending = (result: MemberProbeResult) =>
    result.outcome.code === "BIRTH_NOT_OBSERVED" ||
    result.outcome.code === "INSUFFICIENT_OBSERVATIONS";
  let session: number | undefined;
  let sequence: number | undefined;
  const reset = () => {
    session = undefined;
    sequence = undefined;
    for (const device of devices.values()) resetDevice(device);
  };
  let onAbort = () => {};
  try {
    await new Promise<void>((resolve) => {
      let settled = false;
      let connected = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const fail = (message: string) => {
        if (settled) return;
        reset();
        for (const result of results)
          if (pending(result))
            result.outcome = failure(
              "CONNECTION_FAILED",
              2,
              message,
              "Check the embedded Sparkplug listener, then retry while fresh births are published.",
            );
        finish();
      };
      onAbort = () => {
        if (!connected)
          for (const result of results) if (pending(result)) result.outcome = deadlineOutcome();
        finish();
      };
      context.signal.addEventListener("abort", onAbort, { once: true });
      client.on("error", () => fail("Sparkplug connection or subscription failed."));
      client.on("close", () =>
        fail("Sparkplug listener closed before all requested observations arrived."),
      );
      client.on("connect", () => {
        if (settled) return;
        reset();
        connected = true;
        // The sequence is shared by ALL devices on the node, including unselected ones.
        const prefix = `spBv1.0/${groupId}`;
        client.subscribe(
          [
            `${prefix}/NBIRTH/${edgeNodeId}`,
            `${prefix}/NDEATH/${edgeNodeId}`,
            `${prefix}/NDATA/${edgeNodeId}`,
            `${prefix}/DBIRTH/${edgeNodeId}/+`,
            `${prefix}/DDEATH/${edgeNodeId}/+`,
            `${prefix}/DDATA/${edgeNodeId}/+`,
          ],
          { qos: 1 },
          (error, granted) => {
            if (error || granted?.some((grant) => Number(grant.qos) === 128))
              fail("Sparkplug subscription was refused.");
          },
        );
      });
      client.on("message", (topic, bytes, packet) => {
        if (settled) return;
        const [namespace, group, kind, edge, deviceId, extra] = topic.split("/");
        if (
          namespace !== "spBv1.0" ||
          group !== groupId ||
          edge !== edgeNodeId ||
          extra !== undefined
        )
          return;
        const device = deviceId === undefined ? undefined : devices.get(deviceId);
        try {
          const payload = decodePayload(bytes);
          const metrics = payload.metrics ?? [];
          if (kind === "NDEATH" && deviceId === undefined) {
            const deadSession = metrics.find((metric) => metric.name === "bdSeq")?.longValue;
            if (session !== undefined && deadSession === session) reset();
            return;
          }
          if (kind === "NBIRTH" && deviceId === undefined) {
            reset();
            const bdSeq = metrics.find((metric) => metric.name === "bdSeq");
            if (
              payload.seq !== 0 ||
              bdSeq?.datatype !== 4 ||
              !Number.isInteger(bdSeq.longValue) ||
              (bdSeq.longValue ?? -1) < 0 ||
              (bdSeq.longValue ?? 256) > 255
            )
              throw new Error("Invalid node birth session");
            session = bdSeq.longValue;
            sequence = 0;
            return;
          }
          if (session === undefined) return;
          // Gaps, resets and invalid sequence fields invalidate all alias certificates.
          // Natural 255 -> 0 rollover remains part of the same session.
          if (payload.seq !== ((sequence ?? 0) + 1) % 256) {
            reset();
            return;
          }
          sequence = payload.seq;
          if (!device) return;
          if (kind === "DDEATH") {
            resetDevice(device);
            return;
          }
          if (kind !== "DBIRTH" && kind !== "DDATA") return;
          const birth = kind === "DBIRTH";
          if (birth) {
            resetDevice(device);
            birthDefinitions(device, metrics);
            for (const target of device.targets) {
              if (pending(target.result) && !device.definitions.has(target.metric))
                target.result.outcome = failure(
                  "INVALID_COVERAGE",
                  3,
                  "The observed device birth does not include the requested metric.",
                  "Refresh the manifest and select a metric included in the actual device birth.",
                );
            }
          }
          if (!device.born) return;
          const seen = new Set<string>();
          for (const metric of metrics) {
            const name =
              metric.name ??
              (metric.alias === undefined ? undefined : device.aliases.get(metric.alias));
            if (
              !name ||
              !device.definitions.has(name) ||
              seen.has(name) ||
              (metric.alias !== undefined && device.aliases.get(metric.alias) !== name)
            )
              throw new Error("Unknown or ambiguous metric identity");
            seen.add(name);
            for (const target of device.targets) {
              const { result } = target;
              if (name !== target.metric || !pending(result)) continue;
              if (packet.retain && target.retainedSeen) continue;
              try {
                if (device.definitions.get(name) !== DATATYPES[target.type])
                  throw new Error("Birth datatype mismatch");
                result.observations.push(observe(target, metric, payload, packet.retain, birth));
                target.retainedSeen ||= packet.retain;
                result.outcome =
                  result.observations.length >= context.samples ? VERIFIED : INSUFFICIENT;
              } catch {
                result.outcome = INVALID_RESPONSE;
              }
            }
          }
        } catch {
          if (device === undefined && kind !== "NBIRTH" && kind !== "NDEATH") {
          } else {
            for (const entry of device ? [device] : devices.values()) {
              resetDevice(entry);
              for (const { result } of entry.targets)
                if (pending(result)) result.outcome = INVALID_RESPONSE;
            }
          }
        }
        if (results.every((result) => !pending(result))) finish();
      });
      if (context.signal.aborted) onAbort();
      else client.connect();
    });
  } finally {
    context.signal.removeEventListener("abort", onAbort);
    client.end(true);
    client.stream?.destroy();
  }
  return results;
};
