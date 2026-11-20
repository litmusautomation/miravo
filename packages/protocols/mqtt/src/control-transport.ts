import type { ControlPlaneTransport } from "@miravo/core";

interface MQTTControlTransportTarget {
  publishControlTopic(topic: string, payload: string, retain?: boolean): void;
}

/**
 * MQTT implementation of ControlPlaneTransport.
 */
class MQTTControlTransport implements ControlPlaneTransport {
  readonly #target: MQTTControlTransportTarget;

  constructor(target: MQTTControlTransportTarget) {
    this.#target = target;
  }

  publish(topic: string, payload: string, retain = false): void {
    this.#target.publishControlTopic(topic, payload, retain);
  }
}

export { MQTTControlTransport };
