import {
  controlTopicMetrics,
  controlTopicState,
  DEFAULT_METRICS_PUBLISH_TICKS,
  DEFAULT_STATE_PUBLISH_TICKS,
} from "@miravo/shared";
import type { Engine } from "./engine.ts";
import type { EventBus, MiravoEvents } from "./event-bus.ts";

/**
 * Minimal publish/subscribe interface for control plane transport.
 * Keeps the control plane decoupled from any specific protocol (MQTT, HTTP, etc.).
 */
interface ControlPlaneTransport {
  /** Publish a JSON payload to a control topic. When `retain` is true, the broker stores the last message for immediate delivery to new subscribers. */
  publish(topic: string, payload: string, retain?: boolean): void;
}

interface ControlPlaneOptions {
  /** Factory name used to scope control topics (e.g. `$miravo/{name}/metrics`). */
  readonly factoryName: string;
  /** Engine to read metrics/state from. */
  readonly engine: Engine;
  /** Transport for publishing to control topics. */
  readonly transport: ControlPlaneTransport;
  /** Event bus to listen for tick and structural events. */
  readonly bus: EventBus;
  /** Publish interval for metrics (in ticks). Default: 5. */
  readonly metricsIntervalTicks?: number;
  /** Publish interval for state (in ticks). Default: 30. */
  readonly stateIntervalTicks?: number;
}

interface ControlPlane {
  /** Start listening for ticks and structural events. */
  start(): void;
  /** Unsubscribe from all events and tombstone retained topics. Idempotent. */
  stop(): void;
}

/**
 * Create a control plane that bridges an engine to a transport layer.
 *
 * - Publishes `$miravo/{factoryName}/metrics` every `metricsIntervalTicks` ticks.
 * - Publishes `$miravo/{factoryName}/state` every `stateIntervalTicks` ticks, or
 *   immediately when a structural change (asset add/remove, lifecycle, fault) occurs.
 * - Publish-only: commands go through the authenticated admin HTTP API, never MQTT.
 *
 * @param options - Engine, transport, bus, and optional publish intervals.
 */
function createControlPlane(options: ControlPlaneOptions): ControlPlane {
  const {
    factoryName,
    engine,
    transport,
    bus,
    metricsIntervalTicks = DEFAULT_METRICS_PUBLISH_TICKS,
    stateIntervalTicks = DEFAULT_STATE_PUBLISH_TICKS,
  } = options;
  const topicMetrics = controlTopicMetrics(factoryName);
  const topicState = controlTopicState(factoryName);

  let ticksSinceLastMetrics = 0;
  let ticksSinceLastState = 0;
  let stateDirty = false;
  let started = false;

  const onTick = (_evt: MiravoEvents["tick:complete"]): void => {
    if (!started) return;
    ticksSinceLastMetrics++;
    ticksSinceLastState++;

    if (ticksSinceLastMetrics >= metricsIntervalTicks) {
      try {
        transport.publish(topicMetrics, JSON.stringify(engine.getMetrics()), true);
      } catch {}
      ticksSinceLastMetrics = 0;
    }

    if (stateDirty || ticksSinceLastState >= stateIntervalTicks) {
      try {
        transport.publish(topicState, JSON.stringify(engine.getState()), true);
      } catch {}
      ticksSinceLastState = 0;
      stateDirty = false;
    }
  };

  const markStateDirty = (): void => {
    stateDirty = true;
  };

  function start(): void {
    if (started) return;
    started = true;

    try {
      transport.publish(topicMetrics, JSON.stringify(engine.getMetrics()), true);
    } catch {}
    try {
      transport.publish(topicState, JSON.stringify(engine.getState()), true);
    } catch {}

    bus.on("tick:complete", onTick);
    bus.on("asset:created", markStateDirty);
    bus.on("asset:removed", markStateDirty);
    bus.on("lifecycle:changed", markStateDirty);
    bus.on("asset:maintenance", markStateDirty);
    bus.on("fault:triggered", markStateDirty);
    bus.on("fault:cleared", markStateDirty);
    bus.on("adapter:enabled", markStateDirty);
    bus.on("adapter:disabled", markStateDirty);
  }

  function stop(): void {
    if (!started) return;
    started = false;

    bus.off("tick:complete", onTick);
    bus.off("asset:created", markStateDirty);
    bus.off("asset:removed", markStateDirty);
    bus.off("lifecycle:changed", markStateDirty);
    bus.off("asset:maintenance", markStateDirty);
    bus.off("fault:triggered", markStateDirty);
    bus.off("fault:cleared", markStateDirty);
    bus.off("adapter:enabled", markStateDirty);
    bus.off("adapter:disabled", markStateDirty);

    try {
      transport.publish(topicMetrics, "", true);
    } catch {}
    try {
      transport.publish(topicState, "", true);
    } catch {}

    ticksSinceLastMetrics = 0;
    ticksSinceLastState = 0;
    stateDirty = false;
  }

  return { start, stop };
}

export type { ControlPlane, ControlPlaneOptions, ControlPlaneTransport };
export { createControlPlane };
