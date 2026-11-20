import type {
  AssetDetailSnapshot,
  AvailableAdapter,
  EngineMetricsSnapshot,
  EngineRunState,
  EngineStateSnapshot,
  LoadedTemplate,
  RuntimeEvent,
  RuntimeSnapshot,
  WSMessage,
} from "@miravo/shared";
import { create } from "zustand";

type AssetSummary = EngineStateSnapshot["assets"][number];
type ModelSummary = EngineStateSnapshot["models"][number];

type LineSummary = NonNullable<EngineStateSnapshot["lines"]>[number];
type BootTemplate = EngineStateSnapshot["config"]["template"];

type AdapterMetricsEntry = EngineMetricsSnapshot["adapters"][number];
type RuntimeTickMessage = Extract<WSMessage, { readonly type: "runtime:tick" }>;

interface ReplaceRuntimeOptions {
  readonly preserveConnectionState?: boolean;
  readonly allowSameRevision?: boolean;
  readonly allowRevisionRewind?: boolean;
}

export type RuntimeConnectionState =
  | "booting"
  | "live"
  | "reconnecting"
  | "resyncing"
  | "unauthenticated"
  | "fatal";

interface EngineState {
  connectionState: RuntimeConnectionState;
  connectionStateSince: number;
  reconnectAttempts: number;
  fatalError: string | null;

  lastRevision: number;

  factoryName: string;
  seed: number | null;
  engineState: EngineRunState;
  tick: number;
  simulationTime: number;
  tickIntervalMs: number;
  lastTickReceivedAt: number;
  assetCount: number;
  memberValueCount: number;
  quarantinedAssetCount: number;
  engineErrorsCount: number;
  tickOverrunsCount: number;
  circuitBreakerTripsCount: number;
  tps: number;
  uptimeMs: number;
  speedMultiplier: number;

  assets: AssetSummary[];
  models: ModelSummary[];

  tpsHistory: Array<{ tps: number; tick: number; sampledAtMs: number }>;

  lines: LineSummary[];

  assetDetails: AssetDetailSnapshot[];

  templates: LoadedTemplate[];
  bootTemplate: BootTemplate;

  availableAdapters: AvailableAdapter[];
  adapterMetrics: AdapterMetricsEntry[];

  memberValues: Map<string, Map<string, { value: number | string | boolean; quality: string }>>;

  events: RuntimeEvent[];

  replaceRuntime: (snapshot: RuntimeSnapshot, options?: ReplaceRuntimeOptions) => void;
  applyTick: (data: RuntimeTickMessage) => void;
  applyEvent: (event: RuntimeEvent, revision: number) => void;
  markConnection: (state: RuntimeConnectionState) => void;
  markUnauthenticated: () => void;
  markFatal: (error: string) => void;
  noteReconnectAttempt: () => void;
  resetReconnectAttempts: () => void;
}

const MAX_EVENTS = 200;
const MAX_TPS_HISTORY_SAMPLES = 60;
const TPS_HISTORY_SAMPLE_MS = 1_000;
const SESSION_KEY = "miravo:runtime-snapshot";

function persistSnapshot(snapshot: RuntimeSnapshot): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(snapshot));
  } catch {}
}

function clearPersistedSnapshot(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {}
}

function isSnapshotShape(v: unknown): v is RuntimeSnapshot {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  if (typeof o["revision"] !== "number") return false;
  if (typeof o["state"] !== "object" || o["state"] === null) return false;
  if (typeof o["metrics"] !== "object" || o["metrics"] === null) return false;
  const metrics = o["metrics"] as Record<string, unknown>;
  if (typeof metrics["core"] !== "object" || metrics["core"] === null) return false;
  return Array.isArray(o["templates"]) && Array.isArray(o["assetDetails"]);
}

function restoreSnapshot(): RuntimeSnapshot | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isSnapshotShape(parsed)) {
      clearPersistedSnapshot();
      return null;
    }
    return parsed;
  } catch {
    clearPersistedSnapshot();
    return null;
  }
}

function applySnapshot(snapshot: RuntimeSnapshot): Partial<EngineState> {
  const tick = snapshot.metrics.core.tickCount;
  const tps = snapshot.metrics.core.actualTicksPerSecond;
  const sampledAtMs = Date.now();

  return {
    connectionState: "live",
    connectionStateSince: sampledAtMs,
    reconnectAttempts: 0,
    fatalError: null,
    lastRevision: snapshot.revision,
    factoryName: snapshot.state.factoryName ?? snapshot.metrics.factoryName ?? "",
    seed: snapshot.state.config.seed,
    engineState: snapshot.metrics.core.state,
    tick,
    simulationTime: snapshot.metrics.core.simulationTimeSeconds,
    tickIntervalMs: snapshot.state.config.tickIntervalMs,
    lastTickReceivedAt: sampledAtMs,
    assetCount: snapshot.metrics.core.assetCount,
    memberValueCount: snapshot.metrics.core.memberValueCount,
    quarantinedAssetCount: snapshot.metrics.core.quarantinedAssetCount,
    engineErrorsCount: snapshot.metrics.core.engineErrorsCount,
    tickOverrunsCount: snapshot.metrics.core.tickOverrunsCount,
    circuitBreakerTripsCount: snapshot.metrics.core.circuitBreakerTripsCount,
    tps,
    uptimeMs: snapshot.metrics.core.uptimeMs,
    speedMultiplier: snapshot.state.config.timeMultiplier,
    assets: [...snapshot.state.assets],
    models: [...snapshot.state.models],
    tpsHistory: [{ tick, tps, sampledAtMs }],
    lines: [...(snapshot.state.lines ?? [])],
    assetDetails: [...snapshot.assetDetails],
    templates: [...snapshot.templates],
    bootTemplate: snapshot.state.config.template,
    availableAdapters: snapshot.state.availableAdapters ?? [],
    adapterMetrics: snapshot.metrics.adapters ?? [],
    memberValues: new Map(),
    events: [],
  };
}

function liveConnectionPatch(
  prev: EngineState,
  now: number,
): Pick<
  EngineState,
  "connectionState" | "connectionStateSince" | "reconnectAttempts" | "fatalError"
> {
  if (prev.connectionState !== "live") {
    return {
      connectionState: prev.connectionState,
      connectionStateSince: prev.connectionStateSince,
      reconnectAttempts: prev.reconnectAttempts,
      fatalError: prev.fatalError,
    };
  }
  return {
    connectionState: "live",
    connectionStateSince: prev.connectionState === "live" ? prev.connectionStateSince : now,
    reconnectAttempts: 0,
    fatalError: null,
  };
}

const useEngineStore = create<EngineState>((set, get) => ({
  connectionState: "booting",
  connectionStateSince: Date.now(),
  reconnectAttempts: 0,
  fatalError: null,
  lastRevision: 0,
  factoryName: "",
  seed: null,
  engineState: "idle",
  tick: 0,
  simulationTime: 0,
  tickIntervalMs: 1_000,
  lastTickReceivedAt: 0,
  assetCount: 0,
  memberValueCount: 0,
  quarantinedAssetCount: 0,
  engineErrorsCount: 0,
  tickOverrunsCount: 0,
  circuitBreakerTripsCount: 0,
  tps: 0,
  uptimeMs: 0,
  speedMultiplier: 1,
  assets: [],
  models: [],
  tpsHistory: [],
  lines: [],
  assetDetails: [],
  templates: [],
  bootTemplate: undefined,
  availableAdapters: [],
  adapterMetrics: [],
  memberValues: new Map(),
  events: [],

  replaceRuntime: (snapshot, options) => {
    const currentRevision = get().lastRevision;
    if (currentRevision > 0) {
      if (snapshot.revision < currentRevision && !options?.allowRevisionRewind) return;
      if (snapshot.revision === currentRevision && !options?.allowSameRevision) return;
    }
    set((previous) => {
      const next = applySnapshot(snapshot);
      return options?.preserveConnectionState
        ? {
            ...next,
            connectionState: previous.connectionState,
            connectionStateSince: previous.connectionStateSince,
            reconnectAttempts: previous.reconnectAttempts,
            fatalError: previous.fatalError,
          }
        : next;
    });
    persistSnapshot(snapshot);
  },

  applyTick: (data) => {
    const prev = get();
    if (data.revision <= prev.lastRevision) return;
    const delta = data.delta ?? [];
    const tick = data.tick ?? prev.tick;
    const simulationTime = data.simulationTime ?? prev.simulationTime;
    const assetCount = data.assetCount ?? prev.assetCount;
    const nextTps = data.metrics.core.actualTicksPerSecond;
    const now = Date.now();

    const hasObservableChange =
      delta.length > 0 ||
      tick !== prev.tick ||
      simulationTime !== prev.simulationTime ||
      assetCount !== prev.assetCount ||
      data.metrics.adapters !== prev.adapterMetrics ||
      data.metrics.core.engineErrorsCount !== prev.engineErrorsCount ||
      data.metrics.core.tickOverrunsCount !== prev.tickOverrunsCount ||
      data.metrics.core.circuitBreakerTripsCount !== prev.circuitBreakerTripsCount ||
      data.metrics.core.memberValueCount !== prev.memberValueCount ||
      data.metrics.core.quarantinedAssetCount !== prev.quarantinedAssetCount ||
      nextTps !== prev.tps;

    if (!hasObservableChange) {
      set({
        ...liveConnectionPatch(prev, now),
        lastTickReceivedAt: now,
        lastRevision: data.revision,
        lines: data.lines ? [...data.lines] : prev.lines,
        speedMultiplier: data.timeMultiplier ?? prev.speedMultiplier,
      });
      return;
    }

    const updates: Partial<EngineState> = {
      ...liveConnectionPatch(prev, now),
      tick,
      simulationTime,
      lastTickReceivedAt: now,
      assetCount: assetCount,
      memberValueCount: data.metrics.core.memberValueCount,
      quarantinedAssetCount: data.metrics.core.quarantinedAssetCount,
      engineErrorsCount: data.metrics.core.engineErrorsCount,
      tickOverrunsCount: data.metrics.core.tickOverrunsCount,
      circuitBreakerTripsCount: data.metrics.core.circuitBreakerTripsCount,
      tps: nextTps,
      uptimeMs: data.metrics.core.uptimeMs,
      adapterMetrics: data.metrics.adapters,
      lastRevision: data.revision,
      lines: data.lines ? [...data.lines] : prev.lines,
      speedMultiplier: data.timeMultiplier ?? prev.speedMultiplier,
    };

    const lastSample = prev.tpsHistory.at(-1);
    const nextSample = { tps: nextTps, tick, sampledAtMs: now };
    if (!lastSample || now - lastSample.sampledAtMs >= TPS_HISTORY_SAMPLE_MS) {
      updates.tpsHistory = [...prev.tpsHistory, nextSample].slice(-MAX_TPS_HISTORY_SAMPLES);
    } else {
      updates.tpsHistory = [...prev.tpsHistory.slice(0, -1), nextSample];
    }

    if (delta.length > 0) {
      const memberValues = new Map(prev.memberValues);
      const modified = new Set<string>();

      for (const change of delta) {
        if (!modified.has(change.assetId)) {
          const existing = memberValues.get(change.assetId);
          memberValues.set(change.assetId, new Map(existing));
          modified.add(change.assetId);
        }
        const assetMap = memberValues.get(change.assetId);
        assetMap?.set(change.memberName, { value: change.value, quality: change.quality });
      }

      updates.memberValues = memberValues;
    }

    set(updates);
  },

  applyEvent: (event, revision) => {
    const prev = get();
    if (revision <= prev.lastRevision) return;
    const now = Date.now();
    const events = [event, ...prev.events].slice(0, MAX_EVENTS);
    const base: Partial<EngineState> = {
      ...liveConnectionPatch(prev, now),
      events,
      lastRevision: revision,
    };

    if (event.kind === "asset:removed") {
      const memberValues = new Map(prev.memberValues);
      memberValues.delete(event.id);
      set({ ...base, memberValues });
      return;
    }

    if (event.kind === "fault:triggered" || event.kind === "fault:cleared") {
      const assets = prev.assets.map((inst) => {
        if (inst.id !== event.assetId) return inst;
        const faults =
          event.kind === "fault:triggered"
            ? [...inst.activeFaults, event.fault]
            : inst.activeFaults.filter((f) => f !== event.fault);
        return { ...inst, activeFaults: faults };
      });
      set({ ...base, assets: assets });
      return;
    }

    if (event.kind === "lifecycle:changed" || event.kind === "asset:maintenance") {
      const assets = prev.assets.map((inst) =>
        inst.id === event.assetId
          ? { ...inst, lifecycleStage: event.to, operatingHours: event.operatingHours }
          : inst,
      );
      set({ ...base, assets: assets });
      return;
    }

    if (event.kind === "engine:state") {
      set({ ...base, engineState: event.to });
      return;
    }

    set(base);
  },

  markConnection: (state) => {
    const prev = get().connectionState;
    if (prev === state) return;
    set({ connectionState: state, connectionStateSince: Date.now() });
  },

  markFatal: (error) => {
    set({ connectionState: "fatal", connectionStateSince: Date.now(), fatalError: error });
  },

  markUnauthenticated: () => {
    const prev = get().connectionState;
    if (prev === "unauthenticated") return;
    set({ connectionState: "unauthenticated", connectionStateSince: Date.now() });
  },

  noteReconnectAttempt: () => {
    set((s) => ({ reconnectAttempts: s.reconnectAttempts + 1 }));
  },

  resetReconnectAttempts: () => {
    if (get().reconnectAttempts === 0) return;
    set({ reconnectAttempts: 0 });
  },
}));

export type { AssetSummary, LineSummary };
export { clearPersistedSnapshot, restoreSnapshot, useEngineStore };
