import { isScalarCompatibleWithDataType, MemberDataTypeSchema } from "@miravo/shared";
import { z } from "zod";
import {
  abortable,
  deadlineOutcome,
  failure,
  pendingResult,
  remainingMs,
  VERIFIED,
} from "./result.ts";
import type { MemberProbeResult, ProbeClient, ProbeObservation } from "./types.ts";

const envelopeSchema = z.object({
  value: z.union([z.number(), z.string(), z.boolean()]),
  timestamp: z.number(),
  quality: z.enum(["good", "bad", "uncertain"]),
});

function observation(
  payload: Buffer,
  dataType: string,
  plain: boolean,
  retained: boolean,
): ProbeObservation {
  const declared = MemberDataTypeSchema.safeParse(dataType);
  if (!declared.success) throw new Error("Unknown MQTT member type");
  let value: unknown;
  let protocolMetadata = {};
  if (plain) {
    const text = payload.toString("utf8");
    value =
      declared.data === "String"
        ? text
        : declared.data === "Boolean"
          ? text === "true"
            ? true
            : text === "false"
              ? false
              : null
          : text.trim() === ""
            ? null
            : Number(text);
  } else {
    const envelope = envelopeSchema.parse(JSON.parse(payload.toString("utf8")));
    value = envelope.value;
    protocolMetadata = { protocolTimestamp: envelope.timestamp, quality: envelope.quality };
  }
  if (
    (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
    !isScalarCompatibleWithDataType(value, declared.data)
  )
    throw new Error("MQTT value does not match the declared member type");
  return {
    value,
    receivedAt: new Date().toISOString(),
    sourceKind: retained ? "retained" : "data",
    ...protocolMetadata,
  };
}

export const probeMqtt: ProbeClient = async (context) => {
  if (context.protocol !== "mqtt") throw new Error("MQTT client requires mqtt context");
  const results = context.selections.map(pendingResult);
  const valid = new Map<string, { result: MemberProbeResult; dataType: string }[]>();
  for (const [index, selection] of context.selections.entries()) {
    const result = results[index];
    if (!result) continue;
    const topic = selection.address["topic"];
    if (typeof topic !== "string" || !topic || /[+#]/.test(topic) || topic.includes("\0")) {
      result.outcome = failure(
        "INVALID_COVERAGE",
        3,
        "MQTT member has no concrete publication topic.",
        "Select a member with an exact MQTT topic in the live manifest.",
      );
      continue;
    }
    const targets = valid.get(topic) ?? [];
    targets.push({ result, dataType: selection.tag.dataType });
    valid.set(topic, targets);
  }
  if (valid.size === 0) return results;
  const [{ connect }, { brokerEndpointOptions }] = await abortable(
    Promise.all([import("mqtt"), import("@miravo/mqtt")]),
    context.signal,
  );
  remainingMs(context.deadline);
  const client = connect({
    ...brokerEndpointOptions(context.endpoint),
    reconnectPeriod: 0,
    connectTimeout: remainingMs(context.deadline),
    manualConnect: true,
    clean: true,
  });
  const plain = context.config.payload === "plain";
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
        for (const targets of valid.values())
          for (const { result } of targets) {
            if (result.outcome.code === "INSUFFICIENT_OBSERVATIONS")
              result.outcome = failure(
                "CONNECTION_FAILED",
                2,
                message,
                "Check the embedded MQTT listener and retry.",
              );
          }
        finish();
      };
      const complete = () =>
        results.every((result) => result.outcome.code !== "INSUFFICIENT_OBSERVATIONS");
      onAbort = () => {
        if (!connected)
          for (const result of results) {
            if (result.outcome.code === "INSUFFICIENT_OBSERVATIONS")
              result.outcome = deadlineOutcome();
          }
        finish();
      };
      context.signal.addEventListener("abort", onAbort, { once: true });
      client.on("error", () => fail("MQTT connection or subscription failed."));
      client.on("close", () =>
        fail("MQTT listener closed before all requested publications arrived."),
      );
      client.on("connect", () => {
        if (settled) return;
        connected = true;
        client.subscribe([...valid.keys()], { qos: 0 }, (error, granted) => {
          if (error || granted?.some((grant) => Number(grant.qos) === 128))
            fail("MQTT subscription was refused.");
        });
      });
      client.on("message", (topic, payload, packet) => {
        if (settled) return;
        for (const { result, dataType } of valid.get(topic) ?? []) {
          if (result.outcome.code !== "INSUFFICIENT_OBSERVATIONS") continue;
          if (packet.retain && result.observations.some((entry) => entry.sourceKind === "retained"))
            continue;
          try {
            result.observations.push(observation(payload, dataType, plain, packet.retain));
            if (result.observations.length >= context.samples) result.outcome = VERIFIED;
          } catch {
            result.outcome = failure(
              "INVALID_PROTOCOL_RESPONSE",
              2,
              "MQTT publication does not match the declared payload/type.",
              "Check payload configuration and member types with an application MQTT client.",
            );
          }
        }
        if (complete()) finish();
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
