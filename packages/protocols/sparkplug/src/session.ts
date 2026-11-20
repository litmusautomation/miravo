import { randomUUID } from "node:crypto";
import { brokerEndpointOptions } from "@miravo/mqtt";
import type { SparkplugProtocolConfig } from "@miravo/shared";
import { connect, type MqttClient } from "mqtt";
import { bdSeqMetric, encodePayload, type SparkplugPayload } from "./payload.ts";

/** MQTT callbacks may never arrive after transport loss; all protocol work is bounded. */
export function sessionOperation<T>(client: MqttClient, operation: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      client.off("close", closed);
    };
    const closed = () => {
      cleanup();
      reject(new Error("Sparkplug MQTT session closed. Reconnect and publish fresh births."));
    };
    const timer = setTimeout(() => {
      cleanup();
      client.stream.destroy();
      reject(
        new Error(
          "Sparkplug MQTT operation timed out. Check broker connectivity and ACL permissions.",
        ),
      );
    }, 10_000);
    client.once("close", closed);
    if (!client.connected) {
      closed();
      return;
    }
    try {
      operation().then(
        (result) => {
          cleanup();
          resolve(result);
        },
        (error: unknown) => {
          cleanup();
          reject(error);
        },
      );
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export async function endSession(client: MqttClient): Promise<void> {
  if (!client.connected) {
    client.end(true);
    return;
  }
  try {
    await sessionOperation(client, () => client.endAsync());
  } catch {
    client.end(true);
  }
}

export function waitForConnect(client: MqttClient): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      client.off("connect", connected);
      client.off("error", failed);
      client.off("close", closed);
    };
    const connected = () => {
      cleanup();
      resolve();
    };
    const failed = (error: Error) => {
      cleanup();
      reject(error);
    };
    const closed = () =>
      failed(new Error("Sparkplug MQTT connection closed. Check broker URL and credentials."));
    client.once("connect", connected);
    client.once("error", failed);
    client.once("close", closed);
  });
}

export function hostState(
  bytes: Buffer,
  previous: number,
): { online: boolean; timestamp: number } | undefined {
  let state: unknown;
  try {
    state = JSON.parse(bytes.toString("utf8"));
  } catch {
    return;
  }
  if (
    !state ||
    typeof state !== "object" ||
    !("online" in state) ||
    !("timestamp" in state) ||
    typeof state.online !== "boolean" ||
    typeof state.timestamp !== "number" ||
    !Number.isSafeInteger(state.timestamp) ||
    state.timestamp < 0 ||
    state.timestamp < previous
  )
    return;
  return { online: state.online, timestamp: state.timestamp };
}

export function createSession(
  config: SparkplugProtocolConfig,
  url: string,
  bdSeq: number,
  willTopic: string,
): MqttClient {
  return connect({
    ...brokerEndpointOptions(url),
    protocolVersion: 4,
    clean: true,
    reconnectPeriod: 0,
    resubscribe: false,
    queueQoSZero: false,
    connectTimeout: 10_000,
    keepalive: 30,
    clientId: `miravo-sp-${randomUUID()}`,
    ...(config.username === undefined ? {} : { username: config.username }),
    ...(config.password === undefined ? {} : { password: config.password }),
    will: {
      topic: willTopic,
      payload: encodePayload({ metrics: [bdSeqMetric(bdSeq)] }),
      qos: 1,
      retain: false,
    },
  });
}

/** Publish one Sparkplug packet and measure the acknowledged transport operation. */
export async function publishSessionMessage(
  client: MqttClient,
  topic: string,
  payload: SparkplugPayload,
  options: { readonly type: string; readonly seq: number; readonly qos: 0 | 1 },
): Promise<number> {
  if (!client.connected)
    throw new Error(
      "Sparkplug MQTT session lost during publish. Reconnect and publish fresh birth certificates.",
    );
  const started = performance.now();
  const body =
    options.type === "NDEATH" ? payload : { ...payload, timestamp: Date.now(), seq: options.seq };
  await sessionOperation(client, () =>
    client.publishAsync(topic, encodePayload(body), { qos: options.qos, retain: false }),
  );
  return performance.now() - started;
}

export async function subscribeSession(client: MqttClient, topic: string): Promise<void> {
  const granted = await sessionOperation(client, () => client.subscribeAsync(topic, { qos: 1 }));
  if (granted.some((item) => item.qos !== 1))
    throw new Error(
      `Sparkplug subscription denied for ${topic}. Grant QoS 1 subscribe permission in the broker ACL.`,
    );
}
