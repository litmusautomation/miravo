import { describe, expect, mock, test } from "bun:test";
import type { AdapterMetrics, AvailableAdapter, RuntimeEvent } from "@miravo/shared";
import {
  collectUnseenEvents,
  createTrackerState,
  evaluateActiveFaultsPresent,
  evaluateAdapterConnectionAndHealth,
  evaluateStoppedState,
  prepareTrackerForSnapshot,
  processUnseenRuntimeEvents,
} from "../src/lib/runtime-alerts.ts";

function createAvailableAdapter(name: string): AvailableAdapter {
  return {
    name,
    enabled: true,
    config: {},
  };
}

function createAdapterMetrics(name: string, overrides: Partial<AdapterMetrics> = {}) {
  return {
    name,
    metrics: {
      connected: true,
      messagesPublished: 0,
      messagesAttempted: 0,
      messagesFiltered: 0,
      errorsCount: 0,
      lastPublishMs: 0,
      health: {
        state: "healthy" as const,
        pendingWorkCount: 0,
        completedLastTick: 0,
      },
      ...overrides,
    },
  };
}

function createSnapshot(overrides: Partial<Parameters<typeof evaluateStoppedState>[0]> = {}) {
  return {
    revision: 2,
    connectionState: "live" as const,
    factoryName: "test-sim",
    seed: 42,
    engineState: "running" as const,
    tickIntervalMs: 1_000,
    lastTickReceivedAt: 5_000,
    tps: 1,
    availableAdapters: [createAvailableAdapter("mqtt")],
    adapterMetrics: [createAdapterMetrics("mqtt", { errorsCount: 2 })],
    events: [],
    latestEvent: null,
    activeFaultCount: 0,
    engineErrorsCount: 2,
    tickOverrunsCount: 1,
    circuitBreakerTripsCount: 1,
    quarantinedAssetCount: 1,
    ...overrides,
  };
}

describe("prepareTrackerForSnapshot", () => {
  test("resets stale alert windows when runtime identity changes", () => {
    const previousTracker = createTrackerState();
    previousTracker.primed = true;
    previousTracker.lowThroughputSince = 1_000;
    previousTracker.faultTimestamps = [1_000, 2_000];
    previousTracker.adapterErrors = new Map([["mqtt", { lastCount: 7, timestamps: [1_000] }]]);
    previousTracker.queueGrowth = new Map([["mqtt", { lastPending: 9, streak: 4 }]]);
    previousTracker.lastEngineErrorsCount = 7;
    previousTracker.lastTickOverrunsCount = 4;
    previousTracker.lastCircuitBreakerTripsCount = 3;
    previousTracker.lastQuarantinedAssetCount = 5;
    previousTracker.engineErrorTimestamps = [1_000];
    previousTracker.tickOverrunTimestamps = [1_000];
    previousTracker.circuitBreakerActiveUntil = 60_000;
    previousTracker.quarantineBaselineCount = 3;

    const onRuntimeReplaced = mock(() => {});
    const snapshot = createSnapshot({ factoryName: "other-sim" });

    const prepared = prepareTrackerForSnapshot(
      previousTracker,
      { revision: 8, factoryName: "test-sim", seed: 42 },
      snapshot,
      onRuntimeReplaced,
    );

    expect(prepared.didReset).toBe(true);
    expect(prepared.runtimeMarker).toEqual({
      revision: 2,
      factoryName: "other-sim",
      seed: 42,
    });
    expect(onRuntimeReplaced).toHaveBeenCalledTimes(1);
    expect(prepared.tracker).not.toBe(previousTracker);
    expect(prepared.tracker.primed).toBe(true);
    expect(prepared.tracker.lowThroughputSince).toBeNull();
    expect(prepared.tracker.faultTimestamps).toEqual([]);
    expect(prepared.tracker.engineErrorTimestamps).toEqual([]);
    expect(prepared.tracker.tickOverrunTimestamps).toEqual([]);
    expect(prepared.tracker.circuitBreakerActiveUntil).toBeNull();
    expect(prepared.tracker.quarantineBaselineCount).toBeNull();
    expect(prepared.tracker.lastEngineErrorsCount).toBe(snapshot.engineErrorsCount);
    expect(prepared.tracker.lastTickOverrunsCount).toBe(snapshot.tickOverrunsCount);
    expect(prepared.tracker.lastCircuitBreakerTripsCount).toBe(snapshot.circuitBreakerTripsCount);
    expect(prepared.tracker.lastQuarantinedAssetCount).toBe(snapshot.quarantinedAssetCount);
    expect(prepared.tracker.adapterErrors.get("mqtt")).toEqual({
      lastCount: 2,
      timestamps: [],
    });
    expect(prepared.tracker.queueGrowth.get("mqtt")).toEqual({
      lastPending: 0,
      streak: 0,
    });
  });

  test("keeps the current tracker during same-runtime resync snapshots", () => {
    const tracker = createTrackerState();
    const snapshot = createSnapshot({ revision: 9 });
    const onRuntimeReplaced = mock(() => {});

    const prepared = prepareTrackerForSnapshot(
      tracker,
      { revision: 8, factoryName: "test-sim", seed: 42 },
      snapshot,
      onRuntimeReplaced,
    );

    expect(prepared.didReset).toBe(false);
    expect(prepared.tracker).toBe(tracker);
    expect(onRuntimeReplaced).not.toHaveBeenCalled();
  });

  test("resets when revision rewinds for the same factory identity", () => {
    const tracker = createTrackerState();
    tracker.primed = true;
    tracker.faultTimestamps = [1_000];
    const onRuntimeReplaced = mock(() => {});

    const prepared = prepareTrackerForSnapshot(
      tracker,
      { revision: 20, factoryName: "test-sim", seed: 42 },
      createSnapshot({ revision: 1 }),
      onRuntimeReplaced,
    );

    expect(prepared.didReset).toBe(true);
    expect(prepared.tracker).not.toBe(tracker);
    expect(prepared.tracker.faultTimestamps).toEqual([]);
  });
});

describe("collectUnseenEvents", () => {
  test("returns unseen buffered events in chronological order", () => {
    const seenEvent: RuntimeEvent = {
      kind: "engine:state",
      from: "paused",
      to: "running",
    };
    const events: RuntimeEvent[] = [
      { kind: "engine:state", from: "running", to: "paused" },
      { kind: "fault:triggered", assetId: "pump-001", fault: "low-pressure", effects: {} },
      seenEvent,
    ];

    expect(collectUnseenEvents(events, seenEvent)).toEqual([events[1], events[0]]);
  });
});

describe("processUnseenRuntimeEvents", () => {
  test("counts every unseen fault before a newer non-fault event", () => {
    const tracker = createTrackerState();
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});
    const seenEvent: RuntimeEvent = {
      kind: "engine:state",
      from: "idle",
      to: "running",
    };
    const events: RuntimeEvent[] = [
      { kind: "engine:state", from: "paused", to: "running" },
      { kind: "fault:triggered", assetId: "pump-005", fault: "leak", effects: {} },
      { kind: "fault:triggered", assetId: "pump-004", fault: "leak", effects: {} },
      { kind: "fault:triggered", assetId: "pump-003", fault: "leak", effects: {} },
      { kind: "fault:triggered", assetId: "pump-002", fault: "leak", effects: {} },
      { kind: "fault:triggered", assetId: "pump-001", fault: "leak", effects: {} },
      seenEvent,
    ];

    const latestProcessedEvent = processUnseenRuntimeEvents(
      tracker,
      events,
      seenEvent,
      10_000,
      activateAlert,
      clearAlert,
    );

    expect(latestProcessedEvent).toBe(events[0]);
    expect(tracker.faultTimestamps).toHaveLength(5);
    expect(activateAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "fault-burst",
        kind: "fault-burst",
      }),
      10_000,
    );
  });
});

describe("evaluateStoppedState", () => {
  test("raises a critical stop alert from a stopped snapshot", () => {
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});

    evaluateStoppedState(
      createSnapshot({ engineState: "stopped" }),
      10_000,
      activateAlert,
      clearAlert,
    );

    expect(activateAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "engine-stopped",
        kind: "engine-stopped",
        severity: "critical",
      }),
      10_000,
    );
    expect(clearAlert).not.toHaveBeenCalled();
  });
});

describe("evaluateActiveFaultsPresent", () => {
  test("raises a persistent fleet fault alert while faults remain active", () => {
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});

    evaluateActiveFaultsPresent(
      createSnapshot({ activeFaultCount: 3 }),
      10_000,
      activateAlert,
      clearAlert,
    );

    expect(activateAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "active-faults-present",
        kind: "active-faults-present",
        severity: "warning",
        thresholdLabel: "activeFaultCount > 0",
      }),
      10_000,
    );
    expect(clearAlert).not.toHaveBeenCalled();
  });

  test("clears the fleet fault alert when active fault count returns to zero", () => {
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});

    evaluateActiveFaultsPresent(
      createSnapshot({ activeFaultCount: 0 }),
      12_000,
      activateAlert,
      clearAlert,
    );

    expect(clearAlert).toHaveBeenCalledWith("active-faults-present", 12_000);
    expect(activateAlert).not.toHaveBeenCalled();
  });
});

describe("evaluateAdapterConnectionAndHealth", () => {
  test("does not report a broker disconnect while Sparkplug waits for its primary host", () => {
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});

    evaluateAdapterConnectionAndHealth(
      createTrackerState(),
      createSnapshot({
        availableAdapters: [createAvailableAdapter("sparkplug")],
        adapterMetrics: [
          createAdapterMetrics("sparkplug", {
            connected: false,
            brokerConnected: true,
            publishing: false,
            waitingPrimaryHost: true,
          }),
        ],
      }),
      10_000,
      activateAlert,
      clearAlert,
    );

    expect(clearAlert).toHaveBeenCalledWith("adapter-disconnected:sparkplug", 10_000);
    expect(activateAlert).not.toHaveBeenCalled();
  });

  test.each([
    {
      label: "broker disconnected",
      metrics: { connected: true, brokerConnected: false },
      disconnected: true,
    },
    { label: "legacy adapter disconnected", metrics: { connected: false }, disconnected: true },
    { label: "legacy adapter connected", metrics: { connected: true }, disconnected: false },
  ])("uses transport connection state for $label", ({ metrics, disconnected }) => {
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});

    evaluateAdapterConnectionAndHealth(
      createTrackerState(),
      createSnapshot({ adapterMetrics: [createAdapterMetrics("mqtt", metrics)] }),
      10_000,
      activateAlert,
      clearAlert,
    );

    if (disconnected) {
      expect(activateAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          dedupeKey: "adapter-disconnected:mqtt",
          thresholdLabel: "(brokerConnected ?? connected) === false",
        }),
        10_000,
      );
      expect(clearAlert).not.toHaveBeenCalledWith("adapter-disconnected:mqtt", 10_000);
    } else {
      expect(clearAlert).toHaveBeenCalledWith("adapter-disconnected:mqtt", 10_000);
      expect(activateAlert).not.toHaveBeenCalled();
    }
  });

  test("clears publish-failure alerts when an enabled adapter has no metrics row", () => {
    const tracker = createTrackerState();
    tracker.adapterErrors = new Map([["mqtt", { lastCount: 4, timestamps: [1_000] }]]);
    tracker.queueGrowth = new Map([["mqtt", { lastPending: 8, streak: 3 }]]);
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});

    evaluateAdapterConnectionAndHealth(
      tracker,
      createSnapshot({ adapterMetrics: [] }),
      10_000,
      activateAlert,
      clearAlert,
    );

    expect(clearAlert).toHaveBeenCalledWith("adapter-publish-failure-burst:mqtt", 10_000);
    expect(tracker.adapterErrors.has("mqtt")).toBe(false);
    expect(tracker.queueGrowth.has("mqtt")).toBe(false);
    expect(activateAlert).not.toHaveBeenCalled();
  });

  test("clears queue buildup alert when pending work plateaus", () => {
    const tracker = createTrackerState();
    tracker.queueGrowth = new Map([["mqtt", { lastPending: 7, streak: 3 }]]);
    const activateAlert = mock(() => {});
    const clearAlert = mock(() => {});

    evaluateAdapterConnectionAndHealth(
      tracker,
      createSnapshot({
        adapterMetrics: [
          createAdapterMetrics("mqtt", {
            health: { state: "healthy", pendingWorkCount: 7, completedLastTick: 0 },
          }),
        ],
      }),
      10_000,
      activateAlert,
      clearAlert,
    );

    expect(tracker.queueGrowth.get("mqtt")).toEqual({
      lastPending: 7,
      streak: 0,
    });
    expect(clearAlert).toHaveBeenCalledWith("adapter-queue-buildup:mqtt", 10_000);
    expect(activateAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: "adapter-queue-buildup:mqtt" }),
      10_000,
    );
  });
});
