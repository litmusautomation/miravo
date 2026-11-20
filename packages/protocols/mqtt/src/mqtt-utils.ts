import type { UNSSnapshot, UNSValue } from "@miravo/shared";
import type { MqttClient } from "mqtt";

/** Default bind host for the embedded aedes MQTT broker. */
export const DEFAULT_EMBEDDED_BIND_HOST = "127.0.0.1";

/**
 * Default max messages per embedded drain cycle. Sized for aedes's realistic
 * single-process throughput (~8–10K msg/sec at QoS 0). Configurable via
 * `drain_budget` in the MQTT protocol config.
 */
export const DEFAULT_EMBEDDED_DRAIN_BUDGET = 16_384;

/** Minimal writable-stream shape used for backpressure and listener-limit checks. */
export interface StreamLike {
  readonly writableLength?: number;
  readonly writableHighWaterMark?: number;
  /** When available (net.Socket, Duplex), prevents false MaxListenersExceededWarning. */
  setMaxListeners?: (n: number) => unknown;
  getMaxListeners?: () => number;
  /** WebSocket wrapper (mqtt.js browserStreamBuilder) exposes the raw socket. */
  readonly socket?: { readonly bufferedAmount?: number };
}

/**
 * Internal seams for deterministic tests and environment-independent timing.
 * Production code uses DEFAULT_DEPENDENCIES.
 */
export interface AdapterDependencies {
  readonly now: () => number;
  readonly nowEpochMs: () => number;
  readonly getStream: (client: MqttClient) => StreamLike | null | undefined;
  readonly connectTimeoutMs: number;
  /** Yields control so broker/socket callbacks can drain between publish batches. */
  readonly yieldToEventLoop: () => Promise<void>;
  /** Maximum synchronous publishes before yielding once. */
  readonly publishBatchSize: number;
  /** Timeout (ms) for each embedded publish batch. Tests inject short values. */
  readonly embeddedPublishTimeoutMs: number;
}

/** Concrete listener references stored so they can be safely detached on stop/rollback. */
export interface ClientEventHandlers {
  readonly connect: () => void;
  readonly close: () => void;
  readonly offline: () => void;
  readonly error: (error: Error) => void;
}

/** Extracts the underlying TCP stream from an mqtt.js client, if available. */
function getClientStream(client: MqttClient): StreamLike | null {
  const stream: unknown = client.stream;
  if (stream !== null && typeof stream === "object") {
    // The real stream is a net.Socket (EventEmitter) with setMaxListeners.
    // Cast preserves access to both writable metrics and listener-limit control.
    return stream as StreamLike;
  }
  return null;
}

/** Runtime defaults for timing and stream access. */
export const DEFAULT_DEPENDENCIES: AdapterDependencies = {
  now: () => performance.now(),
  nowEpochMs: () => Date.now(),
  getStream: getClientStream,
  connectTimeoutMs: 10_000,
  yieldToEventLoop: () => new Promise((resolve) => setTimeout(resolve, 0)),
  publishBatchSize: 2048,
  embeddedPublishTimeoutMs: 5_000,
};

/**
 * Builds mqtt.js connect options for the given broker URL and credentials.
 * WebSocket URLs (ws:// / wss://) require forceNativeWebSocket so that
 * mqtt.js uses the runtime's built-in WebSocket instead of the `ws` npm
 * package, which relies on Node.js TLS APIs not yet available in Bun.
 */
export function buildConnectOptions(
  brokerUrl: string,
  clientId: string,
  credentials?: { username: string; password?: string | undefined },
  connectTimeoutMs = 10_000,
) {
  return {
    ...brokerEndpointOptions(brokerUrl),
    clientId,
    reconnectPeriod: 0,
    connectTimeout: connectTimeoutMs,
    ...(credentials !== undefined && {
      username: credentials.username,
      ...(credentials.password !== undefined && { password: credentials.password }),
    }),
  };
}

// mqtt.js calls the deprecated url.parse() on URL strings (DEP0169), so callers pass parsed options.
export function brokerEndpointOptions(brokerUrl: string) {
  const url = new URL(brokerUrl);
  const protocol = url.protocol.slice(0, -1);
  const isWebSocket = protocol === "ws" || protocol === "wss";
  return {
    protocol: protocol as "mqtt" | "mqtts" | "ws" | "wss",
    host: url.hostname.replace(/^\[|\]$/g, ""),
    ...(url.port !== "" && { port: Number(url.port) }),
    ...(isWebSocket && { path: `${url.pathname}${url.search}`, forceNativeWebSocket: true }),
    ...(url.username !== "" && { username: decodeURIComponent(url.username) }),
    ...(url.password !== "" && { password: decodeURIComponent(url.password) }),
  };
}

/**
 * Resolves the local connection URL for the embedded broker.
 * Maps wildcard bind addresses to their loopback equivalents.
 */
export function resolveEmbeddedBrokerUrl(host: string, port: number): string {
  if (host === "0.0.0.0") {
    return `mqtt://127.0.0.1:${port}`;
  }

  if (host === "::") {
    return `mqtt://[::1]:${port}`;
  }

  return `mqtt://${host}:${port}`;
}

/** Generates a URL-safe random ID of the given character count. */
export function nanoid(size: number): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz-";
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let id = "";
  for (const byte of bytes) {
    id += alphabet[byte & 63];
  }
  return id;
}

/** Sanitizes a numeric dependency override. Falls back to `fallback` for NaN/non-finite values. */
export function sanitizeDep(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const floored = Math.floor(value);
  return Number.isFinite(floored) && floored >= 1 ? floored : fallback;
}

/**
 * Captures a UNS snapshot into parallel key/value arrays.
 * The returned arrays are a frozen-in-time copy so the caller can iterate
 * safely even if the underlying Map is mutated mid-tick by new `onTick` calls.
 */
export function captureSnapshot(snapshot: UNSSnapshot): {
  topicKeys: string[];
  topicValues: Readonly<UNSValue>[];
} {
  const total = snapshot.size;
  const topicKeys = new Array<string>(total);
  const topicValues = new Array<Readonly<UNSValue>>(total);
  let j = 0;
  snapshot.forEach((v, k) => {
    topicKeys[j] = k;
    topicValues[j] = v;
    j++;
  });
  return { topicKeys, topicValues };
}
