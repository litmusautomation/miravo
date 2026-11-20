import type { RuntimeEvent } from "@miravo/shared";
import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ALERT_TIMER_MS,
  type AlertRuntimeSnapshot,
  createTrackerState,
  evaluateFaultBurst,
  evaluateSnapshotAlerts,
  prepareTrackerForSnapshot,
  processUnseenRuntimeEvents,
  type TrackerState,
} from "@/lib/runtime-alerts";
import { useAlertsStore } from "@/stores/alerts-store";
import { useEngineStore } from "@/stores/engine-store";

function RuntimeAlertsOrchestrator() {
  const snapshot = useEngineStore(
    useShallow((state) => ({
      revision: state.lastRevision,
      connectionState: state.connectionState,
      connectionStateSince: state.connectionStateSince,
      factoryName: state.factoryName,
      seed: state.seed,
      engineState: state.engineState,
      tickIntervalMs: state.tickIntervalMs,
      lastTickReceivedAt: state.lastTickReceivedAt,
      tps: state.tps,
      availableAdapters: state.availableAdapters,
      adapterMetrics: state.adapterMetrics,
      events: state.events,
      latestEvent: state.events[0] ?? null,
      activeFaultCount: state.assets.reduce((count, asset) => count + asset.activeFaults.length, 0),
      engineErrorsCount: state.engineErrorsCount,
      tickOverrunsCount: state.tickOverrunsCount,
      circuitBreakerTripsCount: state.circuitBreakerTripsCount,
      quarantinedAssetCount: state.quarantinedAssetCount,
    })),
  );
  const activateAlert = useAlertsStore((state) => state.activateAlert);
  const clearAlert = useAlertsStore((state) => state.clearAlert);
  const pruneExpiredAlerts = useAlertsStore((state) => state.pruneExpiredAlerts);
  const resetAlerts = useAlertsStore((state) => state.reset);

  const trackerRef = useRef<TrackerState>(createTrackerState());
  const runtimeMarkerRef = useRef<{
    readonly revision: number;
    readonly factoryName: string;
    readonly seed: number | null;
  } | null>(null);
  const snapshotRef = useRef<AlertRuntimeSnapshot>(snapshot);
  const latestProcessedEventRef = useRef<RuntimeEvent | null>(snapshot.latestEvent);

  useEffect(() => {
    resetAlerts();
    trackerRef.current = createTrackerState();
    runtimeMarkerRef.current = null;
    return () => {
      resetAlerts();
      trackerRef.current = createTrackerState();
      runtimeMarkerRef.current = null;
      latestProcessedEventRef.current = null;
    };
  }, [resetAlerts]);

  useEffect(() => {
    snapshotRef.current = snapshot;
    const prepared = prepareTrackerForSnapshot(
      trackerRef.current,
      runtimeMarkerRef.current,
      snapshot,
      resetAlerts,
    );
    trackerRef.current = prepared.tracker;
    runtimeMarkerRef.current = prepared.runtimeMarker;
    if (prepared.didReset) {
      latestProcessedEventRef.current = snapshot.latestEvent;
    }

    evaluateSnapshotAlerts(trackerRef.current, snapshot, Date.now(), activateAlert, clearAlert);
  }, [activateAlert, clearAlert, resetAlerts, snapshot]);

  useEffect(() => {
    latestProcessedEventRef.current = processUnseenRuntimeEvents(
      trackerRef.current,
      snapshot.events,
      latestProcessedEventRef.current,
      Date.now(),
      activateAlert,
      clearAlert,
    );
  }, [activateAlert, clearAlert, snapshot.events]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      const now = Date.now();
      pruneExpiredAlerts(now);
      evaluateFaultBurst(trackerRef.current, now, activateAlert, clearAlert);
      evaluateSnapshotAlerts(
        trackerRef.current,
        snapshotRef.current,
        now,
        activateAlert,
        clearAlert,
      );
    }, ALERT_TIMER_MS);

    return () => {
      window.clearInterval(interval);
    };
  }, [activateAlert, clearAlert, pruneExpiredAlerts]);

  return null;
}

export { RuntimeAlertsOrchestrator };
