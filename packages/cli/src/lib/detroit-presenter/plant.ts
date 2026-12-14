import type { Engine, MiravoEvents } from "@miravo/core";
import { PresenterConflict } from "./conflict.ts";
import type { Drill } from "./index.ts";

const faults = {
  air: { asset: "compressor-001", fault: "valve_leak" },
  cooling: { asset: "chiller-001", fault: "compressor_failure" },
};
const stations = [
  "cnc-op10",
  "cnc-op20",
  "robot-transfer",
  "press-op40",
  "conveyor-inspect",
  "robot-pack",
];

function id(name: string) {
  return `acme-detroit-${name}`;
}

export function hasDetroitRun(engine: Engine, runId: string) {
  const template = engine.getLoadedTemplates().find((item) => item.templateId === "acme-detroit");
  return (
    template?.templateName === "AcmePrecision Detroit" &&
    template.assetIds.length === 11 &&
    template.assetIds.every(
      (asset) => engine.graph.getNode(asset)?.templateId === template.templateId,
    ) &&
    engine.graph.getNode(id("compressor-001"))?.assetType === "air-compressor" &&
    engine.graph.getNode(id("chiller-001"))?.assetType === "industrial-chiller" &&
    engine.getLines().some((line) => line.line === "detroit") &&
    stations.every((name) => engine.graph.getNode(id(name))?.members.get("run_id")?.value === runId)
  );
}

export function isDetroitRun(engine: Engine, runId: string) {
  return (
    engine.scheduler.isRunning() &&
    !engine.scheduler.isPaused() &&
    engine.getMetrics().core.state === "running" &&
    engine.getTimeMultiplier() === 1 &&
    engine.graph.size === 11 &&
    engine.getLoadedTemplates().length === 1 &&
    hasDetroitRun(engine, runId)
  );
}

export class DetroitPlant {
  private lastTick: number;
  private release: (() => void) | null = null;
  private healthyWindow: { drill: Drill; since: number } | null = null;
  packedSerial: string | null = null;
  constructor(
    private readonly engine: Engine,
    private readonly runId: string,
    private readonly now: () => number,
    private readonly mqtt?: (() => () => void) | undefined,
  ) {
    this.lastTick = now();
    engine.bus.on("tick:complete", this.sample);
    engine.bus.on("flow:serial", this.pack);
  }
  current() {
    return isDetroitRun(this.engine, this.runId);
  }
  private sample = () => {
    this.lastTick = this.now();
    if (this.healthyWindow && !this.healthy(this.healthyWindow.drill)) this.resetRecovery();
  };
  private pack = (event: MiravoEvents["flow:serial"]) => {
    const window = this.healthyWindow;
    if (
      !window ||
      event.runId !== this.runId ||
      event.station !== id("robot-pack") ||
      event.disposition !== "good"
    )
      return;
    const affected =
      window.drill === "air"
        ? ["robot-transfer", "press-op40", "robot-pack"]
        : ["cnc-op10", "cnc-op20"];
    for (const station of affected) {
      const step = event.history.find((entry) => entry.station === id(station));
      if (
        step?.disposition !== "good" ||
        step.started < window.since ||
        step.finished <= step.started
      )
        return;
    }
    this.packedSerial = event.serialId;
  };
  private read(asset: string, name: string) {
    const node = this.engine.graph.getNode(id(asset));
    const member = node?.members.get(name);
    const age = this.now() - this.lastTick;
    if (
      !member ||
      node?.quarantine ||
      member.quality !== "good" ||
      this.engine.scheduler.isPaused() ||
      age < 0 ||
      age >= 3000
    )
      return null;
    return typeof member.value === "number" && Number.isFinite(member.value) ? member.value : null;
  }
  pressure() {
    return this.read("compressor-001", "header_pressure");
  }
  ready(drill: Drill) {
    if (!this.current())
      throw new PresenterConflict(
        "Load the single Detroit template at 1× and use its current production run.",
      );
    if (drill === "mqtt") {
      if (!this.mqtt)
        throw new PresenterConflict(
          "Configure scoped MQTT publication control before starting this drill.",
        );
      return;
    }
    const { asset } = faults[drill];
    if (Object.keys(this.engine.runtime.serializeFaultStates(id(asset))).length)
      throw new PresenterConflict(
        "Wait for the utility fault or precursor to clear before triggering a drill.",
      );
    if (!this.healthy(drill))
      throw new PresenterConflict(
        "Wait for fresh healthy Detroit utility readings before starting the drill.",
      );
  }
  disrupted(drill: Drill) {
    if (drill === "air") return (this.pressure() ?? Infinity) < 6;
    return drill === "cooling" && this.read("chiller-001", "cooling_permit") === 0;
  }
  private healthy(drill: Drill) {
    if (drill === "air")
      return (
        (this.pressure() ?? 0) >= 6.5 &&
        !this.engine.graph.getNode(id("press-op40"))?.activeFaults.has("air_pressure_loss")
      );
    return (
      drill === "cooling" &&
      this.read("chiller-001", "cooling_permit") === 1 &&
      this.read("chiller-001", "flow_proven") === 1 &&
      (this.read("chiller-001", "cooling_service_pu") ?? 0) > 0 &&
      (this.read("pump-coolant", "flow_rate") ?? 0) > 0
    );
  }
  private resetRecovery() {
    this.healthyWindow = null;
    this.packedSerial = null;
  }
  recovered(drill: Drill) {
    if (!this.healthy(drill)) this.resetRecovery();
    else this.healthyWindow ??= { drill, since: this.engine.scheduler.getSimulationTime() };
    return this.packedSerial !== null;
  }
  trigger(drill: Drill) {
    this.ready(drill);
    this.resetRecovery();
    if (drill === "mqtt" && this.mqtt) {
      this.release = this.mqtt();
      return;
    }
    if (drill === "mqtt") throw new PresenterConflict("Enable scoped MQTT publication control.");
    const { fault } = faults[drill];
    const asset = id(faults[drill].asset);
    const { runtime } = this.engine;
    const node = runtime.getAsset(asset);
    // Engine snapshots restore timers by fault name without ownership. Filter only the live lease.
    const serialize = runtime.serializeFaultStates;
    const original = Object.getOwnPropertyDescriptor(runtime, "serializeFaultStates");
    const snapshot = (id: string) => {
      const states = serialize.call(runtime, id);
      if (id === asset && runtime.getAsset(id) === node) delete states[fault];
      return states;
    };
    runtime.serializeFaultStates = snapshot;
    const detach = () => {
      if (runtime.serializeFaultStates === snapshot) {
        if (original) Object.defineProperty(runtime, "serializeFaultStates", original);
        else Reflect.deleteProperty(runtime, "serializeFaultStates");
      }
      this.engine.bus.off("fault:cleared", cleared);
      this.engine.bus.off("asset:removed", removed);
      this.release = null;
    };
    const cleared = (event: MiravoEvents["fault:cleared"]) => {
      if (event.assetId === asset && event.fault === fault) detach();
    };
    const removed = (event: MiravoEvents["asset:removed"]) => {
      if (event.id === asset) detach();
    };
    this.engine.bus.on("fault:cleared", cleared);
    this.engine.bus.on("asset:removed", removed);
    this.release = () => {
      detach();
      if (node && this.engine.runtime.getAsset(asset) === node && node.activeFaults.has(fault))
        this.engine.runtime.clearFault(asset, fault);
    };
    try {
      if (this.engine.runtime.triggerFault(asset, fault) !== "triggered" || !this.release) {
        detach();
        throw new PresenterConflict(
          "Drill could not acquire this utility fault. Check the active template.",
        );
      }
    } catch (error) {
      this.restore();
      throw error;
    }
  }
  owned() {
    return this.release !== null;
  }
  restore() {
    this.release?.();
    this.release = null;
  }
  close() {
    this.engine.bus.off("tick:complete", this.sample);
    this.engine.bus.off("flow:serial", this.pack);
  }
}
