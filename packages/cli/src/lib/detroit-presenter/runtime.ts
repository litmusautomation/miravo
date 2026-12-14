import type { Engine, MiravoEvents } from "@miravo/core";
import type { MQTTAdapter } from "@miravo/mqtt";
import type { DetroitPresenterState } from "@miravo/shared";
import { ZodError } from "zod";
import { controlLog } from "../../logger.ts";
import { PresenterConflict } from "./conflict.ts";
import { DetroitPresenter } from "./index.ts";
import { hasDetroitRun, isDetroitRun } from "./plant.ts";

export function disabledPresenter(): DetroitPresenterState {
  return {
    enabled: false,
    runId: null,
    session: null,
    mqtt: false,
    ownsSession: false,
    serverTime: Date.now(),
  };
}

const sensors = new Set(["acme-detroit-conveyor-inspect", "acme-detroit-pump-coolant"]);

export function openDetroitPresenter(
  engine: Engine,
  runId: string,
  getMqtt: () => MQTTAdapter | null,
  path: string,
) {
  if (!hasDetroitRun(engine, runId)) return;
  let held: MQTTAdapter | null = null;
  function mqttAvailable() {
    const adapter = getMqtt();
    if (!adapter || (held && held !== adapter) || !adapter.getMetrics().connected) return false;
    let count = 0;
    for (const node of engine.graph.getNodes().values()) {
      if (node.protocolScope && !node.protocolScope.includes("mqtt")) continue;
      if (!sensors.has(node.id)) return false;
      count++;
    }
    return count === sensors.size;
  }
  const manager = new DetroitPresenter({
    engine,
    runId,
    path,
    mqttAvailable,
    mqtt() {
      const adapter = getMqtt();
      if (!adapter || !mqttAvailable())
        throw new PresenterConflict("Reconnect Detroit MQTT before triggering the drill.");
      const release = adapter.pausePublication();
      held = adapter;
      return () => {
        release();
        held = null;
      };
    },
  });
  let closed = false;
  function fail(error: unknown) {
    controlLog.error("Presenter failed. Check audit storage and restart Miravo.", error);
    close();
  }
  function tick() {
    try {
      manager.tick();
    } catch (error) {
      fail(error);
    }
  }
  const timer = setInterval(tick, 1000);
  function onRuntimeChange({ assetId }: MiravoEvents["runtime:changed"]) {
    if (assetId !== undefined) return;
    if (engine.scheduler.isPaused() || engine.getTimeMultiplier() !== 1) tick();
  }
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    engine.bus.off("runtime:changed", onRuntimeChange);
    engine.bus.off("asset:created", tick);
    engine.bus.off("asset:removed", tick);
    engine.bus.off("engine:reset", close);
    try {
      manager.close();
    } catch (error) {
      controlLog.error("Presenter close failed. Inspect the simulation and audit storage.", error);
    }
  }
  engine.bus.on("runtime:changed", onRuntimeChange);
  engine.bus.on("asset:created", tick);
  engine.bus.on("asset:removed", tick);
  engine.bus.on("engine:reset", close);
  return {
    close,
    state(operator: string, command?: unknown): DetroitPresenterState {
      if (closed) return disabledPresenter();
      try {
        if (!isDetroitRun(engine, runId)) {
          manager.tick();
          return disabledPresenter();
        }
        const session =
          command === undefined ? manager.status() : manager.command(operator, command);
        return {
          enabled: true,
          runId,
          session,
          mqtt: mqttAvailable(),
          ownsSession: session?.operator === operator,
          serverTime: Date.now(),
        };
      } catch (error) {
        if (!(error instanceof PresenterConflict || error instanceof ZodError)) fail(error);
        throw error;
      }
    },
  };
}

export type PresenterRuntime = ReturnType<typeof openDetroitPresenter>;
