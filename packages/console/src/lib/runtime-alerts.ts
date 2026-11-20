import type { AdapterMetrics, AvailableAdapter, RuntimeEvent } from "@miravo/shared";
import type { OperatorAlertInput } from "@/lib/operator-alerts";
import type { RuntimeConnectionState } from "@/stores/engine-store";

interface AdapterErrorState {
  lastCount: number;
  timestamps: number[];
}

interface QueueGrowthState {
  lastPending: number;
  streak: number;
}

export interface TrackerState {
  primed: boolean;
  lowThroughputSince: number | null;
  faultTimestamps: number[];
  adapterErrors: Map<string, AdapterErrorState>;
  queueGrowth: Map<string, QueueGrowthState>;
  lastEngineErrorsCount: number;
  lastTickOverrunsCount: number;
  lastCircuitBreakerTripsCount: number;
  lastQuarantinedAssetCount: number;
  engineErrorTimestamps: number[];
  tickOverrunTimestamps: number[];
  circuitBreakerActiveUntil: number | null;
  quarantineBaselineCount: number | null;
}

export interface AlertRuntimeSnapshot {
  revision: number;
  connectionState: RuntimeConnectionState;
  connectionStateSince: number;
  factoryName: string;
  seed: number | null;
  engineState: "idle" | "running" | "paused" | "stopped";
  tickIntervalMs: number;
  lastTickReceivedAt: number;
  tps: number;
  availableAdapters: readonly AvailableAdapter[];
  adapterMetrics: ReadonlyArray<{
    readonly name: string;
    readonly metrics: AdapterMetrics;
  }>;
  events: readonly RuntimeEvent[];
  latestEvent: RuntimeEvent | null;
  activeFaultCount: number;
  engineErrorsCount: number;
  tickOverrunsCount: number;
  circuitBreakerTripsCount: number;
  quarantinedAssetCount: number;
}

interface RuntimeMarker {
  readonly revision: number;
  readonly factoryName: string;
  readonly seed: number | null;
}

type ActivateAlert = (input: OperatorAlertInput, now?: number) => void;
type ClearAlert = (dedupeKey: string, now?: number) => void;

export const ALERT_TIMER_MS = 500;

const THROUGHPUT_WINDOW_MS = 15_000;
const THROUGHPUT_MIN_RATIO = 0.6;
const FAULT_BURST_WINDOW_MS = 90_000;
const FAULT_BURST_THRESHOLD = 5;
const ADAPTER_ERROR_WINDOW_MS = 90_000;
const ADAPTER_ERROR_THRESHOLD = 3;
const ADAPTER_QUEUE_MIN_STREAK = 3;
const ADAPTER_QUEUE_MIN_PENDING = 5;
const ENGINE_ERROR_WINDOW_MS = 90_000;
const ENGINE_ERROR_THRESHOLD = 5;
const TICK_OVERRUN_WINDOW_MS = 45_000;
const TICK_OVERRUN_THRESHOLD = 3;
const CIRCUIT_BREAKER_ACTIVE_MS = 90_000;
const MAX_WINDOW_SAMPLES = 256;

function formatWindowSeconds(windowMs: number): string {
  return `${Math.round(windowMs / 1_000)}s`;
}

export function createTrackerState(): TrackerState {
  return {
    primed: false,
    lowThroughputSince: null,
    faultTimestamps: [],
    adapterErrors: new Map(),
    queueGrowth: new Map(),
    lastEngineErrorsCount: 0,
    lastTickOverrunsCount: 0,
    lastCircuitBreakerTripsCount: 0,
    lastQuarantinedAssetCount: 0,
    engineErrorTimestamps: [],
    tickOverrunTimestamps: [],
    circuitBreakerActiveUntil: null,
    quarantineBaselineCount: null,
  };
}

function pruneWindow(timestamps: readonly number[], now: number, windowMs: number): number[] {
  const pruned = timestamps.filter((timestamp) => now - timestamp <= windowMs);
  return pruned.length <= MAX_WINDOW_SAMPLES ? pruned : pruned.slice(-MAX_WINDOW_SAMPLES);
}

function pushRepeatedTimestamp(timestamps: number[], now: number, count: number): number[] {
  if (count <= 0) return timestamps;
  const boundedCount = Math.min(count, MAX_WINDOW_SAMPLES);
  const retainCount = Math.max(0, MAX_WINDOW_SAMPLES - boundedCount);
  const next = timestamps.slice(-retainCount);
  for (let index = 0; index < boundedCount; index++) {
    next.push(now);
  }
  return next;
}

function adapterMap(
  entries: AlertRuntimeSnapshot["adapterMetrics"],
): ReadonlyMap<string, AdapterMetrics> {
  return new Map(entries.map((entry) => [entry.name, entry.metrics]));
}

function enabledAdapterNames(adapters: readonly AvailableAdapter[]): ReadonlySet<string> {
  return new Set(adapters.filter((adapter) => adapter.enabled).map((adapter) => adapter.name));
}

function alertLinkForAdapter(name: string): string {
  void name;
  return "/control";
}

function evaluateStall(
  snapshot: AlertRuntimeSnapshot,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): boolean {
  const dedupeKey = "engine-stalled";
  if (
    snapshot.connectionState !== "live" ||
    snapshot.engineState !== "running" ||
    snapshot.lastTickReceivedAt <= 0
  ) {
    clearFn(dedupeKey, now);
    return false;
  }

  const overdueMs = now - snapshot.lastTickReceivedAt;
  const thresholdMs = snapshot.tickIntervalMs * 2;
  if (overdueMs <= thresholdMs) {
    clearFn(dedupeKey, now);
    return false;
  }

  alertFn(
    {
      dedupeKey,
      kind: "engine-stalled",
      severity: "critical",
      title: "Engine stalled",
      summary: `No tick received for ${(overdueMs / 1_000).toFixed(1)}s while the factory is running.`,
      sourceLabel: "Engine",
      thresholdLabel: `> ${(thresholdMs / 1_000).toFixed(1)}s without tick`,
      metricLabel: `${(overdueMs / 1_000).toFixed(1)}s since last tick`,
      href: "/control",
    },
    now,
  );
  return true;
}

function evaluateThroughput(
  tracker: TrackerState,
  snapshot: AlertRuntimeSnapshot,
  now: number,
  stalled: boolean,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  const dedupeKey = "throughput-collapse";
  if (
    stalled ||
    snapshot.connectionState !== "live" ||
    snapshot.engineState !== "running" ||
    snapshot.tickIntervalMs <= 0
  ) {
    tracker.lowThroughputSince = null;
    clearFn(dedupeKey, now);
    return;
  }

  const expectedTps = 1_000 / snapshot.tickIntervalMs;
  const thresholdTps = expectedTps * THROUGHPUT_MIN_RATIO;
  if (snapshot.tps >= thresholdTps) {
    tracker.lowThroughputSince = null;
    clearFn(dedupeKey, now);
    return;
  }

  tracker.lowThroughputSince ??= now;
  if (now - tracker.lowThroughputSince < THROUGHPUT_WINDOW_MS) {
    clearFn(dedupeKey, now);
    return;
  }

  alertFn(
    {
      dedupeKey,
      kind: "throughput-collapse",
      severity: "warning",
      title: "Throughput collapsed",
      summary: `Actual TPS is ${snapshot.tps.toFixed(2)} against expected ${expectedTps.toFixed(2)} for ${formatWindowSeconds(THROUGHPUT_WINDOW_MS)}.`,
      sourceLabel: "Engine",
      thresholdLabel: `< ${thresholdTps.toFixed(2)} tps for ${formatWindowSeconds(THROUGHPUT_WINDOW_MS)}`,
      metricLabel: `${snapshot.tps.toFixed(2)} current tps`,
      href: "/control",
    },
    now,
  );
}

export function evaluateAdapterConnectionAndHealth(
  tracker: TrackerState,
  snapshot: AlertRuntimeSnapshot,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  const enabled = enabledAdapterNames(snapshot.availableAdapters);
  const metricsByAdapter = adapterMap(snapshot.adapterMetrics);

  for (const [name] of tracker.adapterErrors) {
    if (!enabled.has(name)) tracker.adapterErrors.delete(name);
  }
  for (const [name] of tracker.queueGrowth) {
    if (!enabled.has(name)) tracker.queueGrowth.delete(name);
  }

  for (const adapter of snapshot.availableAdapters) {
    const link = alertLinkForAdapter(adapter.name);
    const disconnectedKey = `adapter-disconnected:${adapter.name}`;
    const saturatedKey = `adapter-saturated:${adapter.name}`;
    const queueKey = `adapter-queue-buildup:${adapter.name}`;
    const errorKey = `adapter-publish-failure-burst:${adapter.name}`;

    if (!adapter.enabled) {
      clearFn(disconnectedKey, now);
      clearFn(saturatedKey, now);
      clearFn(queueKey, now);
      clearFn(errorKey, now);
      tracker.queueGrowth.delete(adapter.name);
      continue;
    }

    const metrics = metricsByAdapter.get(adapter.name);
    if (!metrics) {
      clearFn(disconnectedKey, now);
      clearFn(saturatedKey, now);
      clearFn(queueKey, now);
      clearFn(errorKey, now);
      tracker.adapterErrors.delete(adapter.name);
      tracker.queueGrowth.delete(adapter.name);
      continue;
    }

    if (!(metrics.brokerConnected ?? metrics.connected)) {
      alertFn(
        {
          dedupeKey: disconnectedKey,
          kind: "adapter-disconnected",
          severity: "warning",
          title: `${adapter.name.toUpperCase()} disconnected`,
          summary: `${adapter.name.toUpperCase()} is enabled but currently disconnected.`,
          sourceLabel: `Adapter · ${adapter.name.toUpperCase()}`,
          thresholdLabel: "(brokerConnected ?? connected) === false",
          metricLabel: "connection lost",
          href: link,
        },
        now,
      );
    } else {
      clearFn(disconnectedKey, now);
    }

    if (metrics.health?.state === "saturated") {
      alertFn(
        {
          dedupeKey: saturatedKey,
          kind: "adapter-saturated",
          severity: "warning",
          title: `${adapter.name.toUpperCase()} saturated`,
          summary: `${adapter.name.toUpperCase()} reports saturated drain health.`,
          sourceLabel: `Adapter · ${adapter.name.toUpperCase()}`,
          thresholdLabel: "health.state === saturated",
          metricLabel: `${metrics.health.pendingWorkCount} queued`,
          href: link,
        },
        now,
      );
    } else {
      clearFn(saturatedKey, now);
    }

    const pending = metrics.health?.pendingWorkCount ?? 0;
    const queueState = tracker.queueGrowth.get(adapter.name) ?? { lastPending: pending, streak: 0 };
    queueState.streak =
      pending > queueState.lastPending && pending >= ADAPTER_QUEUE_MIN_PENDING
        ? queueState.streak + 1
        : 0;
    queueState.lastPending = pending;
    tracker.queueGrowth.set(adapter.name, queueState);

    if (queueState.streak >= ADAPTER_QUEUE_MIN_STREAK) {
      alertFn(
        {
          dedupeKey: queueKey,
          kind: "adapter-queue-buildup",
          severity: "warning",
          title: `${adapter.name.toUpperCase()} queue building`,
          summary: `${adapter.name.toUpperCase()} queue has grown for ${queueState.streak} consecutive samples.`,
          sourceLabel: `Adapter · ${adapter.name.toUpperCase()}`,
          thresholdLabel: `>= ${ADAPTER_QUEUE_MIN_STREAK} growth samples`,
          metricLabel: `${pending} queued`,
          href: link,
        },
        now,
      );
    } else {
      clearFn(queueKey, now);
    }

    const errorState = tracker.adapterErrors.get(adapter.name) ?? {
      lastCount: metrics.errorsCount,
      timestamps: [],
    };
    const newErrors = Math.max(0, metrics.errorsCount - errorState.lastCount);
    errorState.timestamps = pruneWindow(
      pushRepeatedTimestamp(errorState.timestamps, now, newErrors),
      now,
      ADAPTER_ERROR_WINDOW_MS,
    );
    errorState.lastCount = metrics.errorsCount;
    tracker.adapterErrors.set(adapter.name, errorState);

    if (errorState.timestamps.length >= ADAPTER_ERROR_THRESHOLD) {
      alertFn(
        {
          dedupeKey: errorKey,
          kind: "adapter-publish-failure-burst",
          severity: "warning",
          title: `${adapter.name.toUpperCase()} publish failures`,
          summary: `${adapter.name.toUpperCase()} recorded ${errorState.timestamps.length} publish errors in the last ${formatWindowSeconds(ADAPTER_ERROR_WINDOW_MS)}.`,
          sourceLabel: `Adapter · ${adapter.name.toUpperCase()}`,
          thresholdLabel: `>= ${ADAPTER_ERROR_THRESHOLD} errors in ${formatWindowSeconds(ADAPTER_ERROR_WINDOW_MS)}`,
          metricLabel: `${errorState.timestamps.length} errors / ${formatWindowSeconds(ADAPTER_ERROR_WINDOW_MS)}`,
          href: link,
        },
        now,
      );
    } else {
      clearFn(errorKey, now);
    }
  }
}

function evaluateCoreCounterBursts(
  tracker: TrackerState,
  snapshot: AlertRuntimeSnapshot,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  const newEngineErrors = Math.max(0, snapshot.engineErrorsCount - tracker.lastEngineErrorsCount);
  tracker.engineErrorTimestamps = pruneWindow(
    pushRepeatedTimestamp(tracker.engineErrorTimestamps, now, newEngineErrors),
    now,
    ENGINE_ERROR_WINDOW_MS,
  );
  tracker.lastEngineErrorsCount = snapshot.engineErrorsCount;

  if (tracker.engineErrorTimestamps.length >= ENGINE_ERROR_THRESHOLD) {
    alertFn(
      {
        dedupeKey: "engine-error-burst",
        kind: "engine-error-burst",
        severity: "warning",
        title: "Engine error burst",
        summary: `${tracker.engineErrorTimestamps.length} engine errors were recorded in the last ${formatWindowSeconds(ENGINE_ERROR_WINDOW_MS)}.`,
        sourceLabel: "Engine",
        thresholdLabel: `>= ${ENGINE_ERROR_THRESHOLD} errors in ${formatWindowSeconds(ENGINE_ERROR_WINDOW_MS)}`,
        metricLabel: `${tracker.engineErrorTimestamps.length} errors / ${formatWindowSeconds(ENGINE_ERROR_WINDOW_MS)}`,
        href: "/control",
      },
      now,
    );
  } else {
    clearFn("engine-error-burst", now);
  }

  const newOverruns = Math.max(0, snapshot.tickOverrunsCount - tracker.lastTickOverrunsCount);
  tracker.tickOverrunTimestamps = pruneWindow(
    pushRepeatedTimestamp(tracker.tickOverrunTimestamps, now, newOverruns),
    now,
    TICK_OVERRUN_WINDOW_MS,
  );
  tracker.lastTickOverrunsCount = snapshot.tickOverrunsCount;

  if (tracker.tickOverrunTimestamps.length >= TICK_OVERRUN_THRESHOLD) {
    alertFn(
      {
        dedupeKey: "tick-overrun-burst",
        kind: "tick-overrun-burst",
        severity: "warning",
        title: "Tick overrun burst",
        summary: `${tracker.tickOverrunTimestamps.length} tick overruns were recorded in the last ${formatWindowSeconds(TICK_OVERRUN_WINDOW_MS)}.`,
        sourceLabel: "Engine",
        thresholdLabel: `>= ${TICK_OVERRUN_THRESHOLD} overruns in ${formatWindowSeconds(TICK_OVERRUN_WINDOW_MS)}`,
        metricLabel: `${tracker.tickOverrunTimestamps.length} overruns / ${formatWindowSeconds(TICK_OVERRUN_WINDOW_MS)}`,
        href: "/control",
      },
      now,
    );
  } else {
    clearFn("tick-overrun-burst", now);
  }

  const newBreakerTrips = Math.max(
    0,
    snapshot.circuitBreakerTripsCount - tracker.lastCircuitBreakerTripsCount,
  );
  tracker.lastCircuitBreakerTripsCount = snapshot.circuitBreakerTripsCount;

  if (newBreakerTrips > 0) {
    tracker.circuitBreakerActiveUntil = now + CIRCUIT_BREAKER_ACTIVE_MS;
    alertFn(
      {
        dedupeKey: "circuit-breaker-tripped",
        kind: "circuit-breaker-tripped",
        severity: "critical",
        title: "Circuit breaker tripped",
        summary: `${newBreakerTrips} new circuit breaker trip${newBreakerTrips === 1 ? "" : "s"} detected.`,
        sourceLabel: "Engine",
        thresholdLabel: "trip count increased",
        metricLabel: `${snapshot.circuitBreakerTripsCount} total trips`,
        href: "/control",
      },
      now,
    );
  } else if (
    tracker.circuitBreakerActiveUntil !== null &&
    now > tracker.circuitBreakerActiveUntil
  ) {
    tracker.circuitBreakerActiveUntil = null;
    clearFn("circuit-breaker-tripped", now);
  }

  if (snapshot.quarantinedAssetCount > tracker.lastQuarantinedAssetCount) {
    tracker.quarantineBaselineCount ??= tracker.lastQuarantinedAssetCount;
    alertFn(
      {
        dedupeKey: "quarantine-increase",
        kind: "quarantine-increase",
        severity: "warning",
        title: "Quarantined assets grew",
        summary: `Quarantined assets increased from ${tracker.quarantineBaselineCount} to ${snapshot.quarantinedAssetCount}.`,
        sourceLabel: "Engine",
        thresholdLabel: "quarantined count increased",
        metricLabel: `${snapshot.quarantinedAssetCount} quarantined`,
        href: "/control",
      },
      now,
    );
  } else if (
    tracker.quarantineBaselineCount !== null &&
    snapshot.quarantinedAssetCount <= tracker.quarantineBaselineCount
  ) {
    tracker.quarantineBaselineCount = null;
    clearFn("quarantine-increase", now);
  }
  tracker.lastQuarantinedAssetCount = snapshot.quarantinedAssetCount;
}

export function evaluateActiveFaultsPresent(
  snapshot: AlertRuntimeSnapshot,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  const dedupeKey = "active-faults-present";
  if (snapshot.activeFaultCount <= 0) {
    clearFn(dedupeKey, now);
    return;
  }

  alertFn(
    {
      dedupeKey,
      kind: "active-faults-present",
      severity: "warning",
      title: "Assets have active faults",
      summary: `${snapshot.activeFaultCount} active fault${snapshot.activeFaultCount === 1 ? "" : "s"} currently latched across running assets.`,
      sourceLabel: "Assets",
      thresholdLabel: "activeFaultCount > 0",
      metricLabel: `${snapshot.activeFaultCount} active fault${snapshot.activeFaultCount === 1 ? "" : "s"}`,
      href: "/control",
      eventHref: "/events?type=fault%3Atriggered",
    },
    now,
  );
}

export function evaluateStoppedState(
  snapshot: AlertRuntimeSnapshot,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  const dedupeKey = "engine-stopped";
  if (snapshot.connectionState !== "live" || snapshot.engineState !== "stopped") {
    clearFn(dedupeKey, now);
    return;
  }

  alertFn(
    {
      dedupeKey,
      kind: "engine-stopped",
      severity: "critical",
      title: "Engine stopped",
      summary: "Engine is currently in the stopped state.",
      sourceLabel: "Engine",
      thresholdLabel: 'engineState === "stopped"',
      metricLabel: "stopped",
      href: "/control",
    },
    now,
  );
}

export function evaluateFaultBurst(
  tracker: TrackerState,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  tracker.faultTimestamps = pruneWindow(tracker.faultTimestamps, now, FAULT_BURST_WINDOW_MS);
  if (tracker.faultTimestamps.length >= FAULT_BURST_THRESHOLD) {
    alertFn(
      {
        dedupeKey: "fault-burst",
        kind: "fault-burst",
        severity: "warning",
        title: "Fault burst detected",
        summary: `${tracker.faultTimestamps.length} faults were triggered in the last ${formatWindowSeconds(FAULT_BURST_WINDOW_MS)}.`,
        sourceLabel: "Assets",
        thresholdLabel: `>= ${FAULT_BURST_THRESHOLD} faults in ${formatWindowSeconds(FAULT_BURST_WINDOW_MS)}`,
        metricLabel: `${tracker.faultTimestamps.length} fault triggers / ${formatWindowSeconds(FAULT_BURST_WINDOW_MS)}`,
        href: "/control",
        eventHref: "/events?type=fault%3Atriggered",
      },
      now,
    );
  } else {
    clearFn("fault-burst", now);
  }
}

export function collectUnseenEvents(
  events: readonly RuntimeEvent[],
  latestProcessedEvent: RuntimeEvent | null,
): readonly RuntimeEvent[] {
  if (events.length === 0) return [];
  if (!latestProcessedEvent) return [...events].reverse();

  const latestProcessedIndex = events.indexOf(latestProcessedEvent);
  if (latestProcessedIndex === 0) return [];
  if (latestProcessedIndex === -1) return [...events].reverse();

  return events.slice(0, latestProcessedIndex).reverse();
}

function processImmediateRuntimeAlertEvent(
  tracker: TrackerState,
  event: RuntimeEvent,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  if (event.kind === "fault:triggered") {
    tracker.faultTimestamps = pruneWindow(
      [...tracker.faultTimestamps, now],
      now,
      FAULT_BURST_WINDOW_MS,
    );
    evaluateFaultBurst(tracker, now, alertFn, clearFn);
    return;
  }

  if (event.kind === "engine:state" && event.to === "stopped" && event.from !== "idle") {
    alertFn(
      {
        dedupeKey: "engine-stopped",
        kind: "engine-stopped",
        severity: "critical",
        title: "Engine stopped",
        summary: "Engine transitioned to stopped state while the console was connected.",
        sourceLabel: "Engine",
        thresholdLabel: "engine state changed to stopped",
        metricLabel: `${event.from} → ${event.to}`,
        href: "/control",
      },
      now,
    );
    return;
  }

  if (event.kind === "engine:state" && event.to !== "stopped") {
    clearFn("engine-stopped", now);
  }
}

export function evaluateSnapshotAlerts(
  tracker: TrackerState,
  snapshot: AlertRuntimeSnapshot,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): void {
  evaluateAdapterConnectionAndHealth(tracker, snapshot, now, alertFn, clearFn);
  evaluateCoreCounterBursts(tracker, snapshot, now, alertFn, clearFn);
  evaluateActiveFaultsPresent(snapshot, now, alertFn, clearFn);
  const stalled = evaluateStall(snapshot, now, alertFn, clearFn);
  evaluateThroughput(tracker, snapshot, now, stalled, alertFn, clearFn);
  evaluateStoppedState(snapshot, now, alertFn, clearFn);
}

export function processUnseenRuntimeEvents(
  tracker: TrackerState,
  events: readonly RuntimeEvent[],
  latestProcessedEvent: RuntimeEvent | null,
  now: number,
  alertFn: ActivateAlert,
  clearFn: ClearAlert,
): RuntimeEvent | null {
  const unseenEvents = collectUnseenEvents(events, latestProcessedEvent);
  for (const event of unseenEvents) {
    processImmediateRuntimeAlertEvent(tracker, event, now, alertFn, clearFn);
  }
  return events[0] ?? latestProcessedEvent;
}

function primeTracker(tracker: TrackerState, snapshot: AlertRuntimeSnapshot): void {
  tracker.primed = true;
  tracker.lastEngineErrorsCount = snapshot.engineErrorsCount;
  tracker.lastTickOverrunsCount = snapshot.tickOverrunsCount;
  tracker.lastCircuitBreakerTripsCount = snapshot.circuitBreakerTripsCount;
  tracker.lastQuarantinedAssetCount = snapshot.quarantinedAssetCount;

  tracker.adapterErrors = new Map(
    snapshot.adapterMetrics.map((entry) => [
      entry.name,
      { lastCount: entry.metrics.errorsCount, timestamps: [] },
    ]),
  );
  tracker.queueGrowth = new Map(
    snapshot.adapterMetrics.map((entry) => [
      entry.name,
      {
        lastPending: entry.metrics.health?.pendingWorkCount ?? 0,
        streak: 0,
      },
    ]),
  );
}

function didReplaceRuntimeSnapshot(
  previousMarker: RuntimeMarker | null,
  snapshot: AlertRuntimeSnapshot,
): boolean {
  return (
    previousMarker !== null &&
    (previousMarker.factoryName !== snapshot.factoryName ||
      previousMarker.seed !== snapshot.seed ||
      snapshot.revision < previousMarker.revision)
  );
}

export function prepareTrackerForSnapshot(
  tracker: TrackerState,
  previousMarker: RuntimeMarker | null,
  snapshot: AlertRuntimeSnapshot,
  onRuntimeReplaced: () => void,
): {
  readonly didReset: boolean;
  readonly runtimeMarker: RuntimeMarker;
  readonly tracker: TrackerState;
} {
  const didReset = didReplaceRuntimeSnapshot(previousMarker, snapshot);
  const nextTracker = didReset ? createTrackerState() : tracker;

  if (didReset) {
    onRuntimeReplaced();
  }

  if (!nextTracker.primed) {
    primeTracker(nextTracker, snapshot);
  }

  return {
    didReset,
    runtimeMarker: {
      revision: snapshot.revision,
      factoryName: snapshot.factoryName,
      seed: snapshot.seed,
    },
    tracker: nextTracker,
  };
}
