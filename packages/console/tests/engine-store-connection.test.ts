import { afterEach, describe, expect, test } from "bun:test";
import type { RuntimeSnapshot } from "@miravo/shared";
import { useEngineStore } from "../src/stores/engine-store";

function reset() {
  useEngineStore.setState({
    connectionState: "booting",
    connectionStateSince: 0,
    reconnectAttempts: 0,
    fatalError: null,
    lastRevision: 0,
    tick: 0,
    simulationTime: 0,
    assetCount: 0,
    memberValueCount: 0,
    quarantinedAssetCount: 0,
    engineErrorsCount: 0,
    tickOverrunsCount: 0,
    circuitBreakerTripsCount: 0,
    tps: 0,
    uptimeMs: 0,
    adapterMetrics: [],
    events: [],
    engineState: "idle",
  });
}

afterEach(() => {
  reset();
});

function createRuntimeSnapshot(revision: number, assetId: string): RuntimeSnapshot {
  return {
    revision,
    controlTokenRequired: true,
    state: {
      factoryName: "test-sim",
      models: [
        {
          name: "pump",
          memberCount: 1,
          faultCount: 0,
          faultNames: [],
          hasLifecycle: true,
        },
      ],
      assets: [
        {
          id: assetId,
          model: "pump",
          browsePath: ["Area", assetId],
          lifecycleStage: "running",
          operatingHours: 0,
          activeFaults: [],
          isQuarantined: false,
        },
      ],
      config: {
        seed: 1,
        tickIntervalMs: 1_000,
        timeMultiplier: 1,
        adapters: [],
      },
      availableAdapters: [],
    },
    metrics: {
      factoryName: "test-sim",
      core: {
        state: "running",
        tickCount: revision,
        simulationTimeSeconds: revision,
        assetCount: 1,
        memberValueCount: 0,
        quarantinedAssetCount: 0,
        engineErrorsCount: 0,
        tickOverrunsCount: 0,
        circuitBreakerTripsCount: 0,
        uptimeMs: revision * 1_000,
        actualTicksPerSecond: 1,
      },
      fleet: {
        modelBreakdown: [{ model: "pump", count: 1 }],
        lifecycleBreakdown: { running: 1 },
        activeFaultCount: 0,
        faultBreakdown: [],
      },
      adapters: [],
    },
    templates: [],
    assetDetails: [],
  };
}

describe("engine-store connection tracking", () => {
  test("markConnection records the transition timestamp when state changes", () => {
    reset();
    useEngineStore.setState({ connectionStateSince: 0 });
    const before = Date.now();
    useEngineStore.getState().markConnection("reconnecting");
    const { connectionState, connectionStateSince } = useEngineStore.getState();
    expect(connectionState).toBe("reconnecting");
    expect(connectionStateSince).toBeGreaterThanOrEqual(before);
  });

  test("markConnection is a no-op for the same state", () => {
    reset();
    useEngineStore.getState().markConnection("reconnecting");
    const t1 = useEngineStore.getState().connectionStateSince;

    useEngineStore.getState().markConnection("reconnecting");
    const t2 = useEngineStore.getState().connectionStateSince;
    expect(t2).toBe(t1);
  });

  test("noteReconnectAttempt increments and resetReconnectAttempts clears", () => {
    reset();
    const s = useEngineStore.getState();
    s.noteReconnectAttempt();
    s.noteReconnectAttempt();
    s.noteReconnectAttempt();
    expect(useEngineStore.getState().reconnectAttempts).toBe(3);

    s.resetReconnectAttempts();
    expect(useEngineStore.getState().reconnectAttempts).toBe(0);
  });

  test("markFatal records the error and timestamp", () => {
    reset();
    const before = Date.now();
    useEngineStore.getState().markFatal("cannot reach server");
    const next = useEngineStore.getState();
    expect(next.connectionState).toBe("fatal");
    expect(next.fatalError).toBe("cannot reach server");
    expect(next.connectionStateSince).toBeGreaterThanOrEqual(before);
  });

  test("events and ticks cannot finish a pending structural resync", () => {
    const store = useEngineStore.getState();
    const snapshot = createRuntimeSnapshot(10, "pump-001");
    snapshot.metrics.core.state = "paused";
    store.replaceRuntime(snapshot);
    store.markConnection("resyncing");
    store.applyEvent({ kind: "engine:state", from: "paused", to: "running" }, 11);
    expect(useEngineStore.getState().connectionState).toBe("resyncing");
    store.applyTick({
      type: "runtime:tick",
      revision: 12,
      tick: 11,
      simulationTime: 11,
      assetCount: 1,
      delta: [],
      metrics: { core: snapshot.metrics.core, adapters: snapshot.metrics.adapters },
    });
    expect(useEngineStore.getState().connectionState).toBe("resyncing");
    expect(useEngineStore.getState().tick).toBe(11);
    store.replaceRuntime(createRuntimeSnapshot(20, "pump-001"));
    expect(useEngineStore.getState().connectionState).toBe("live");
  });

  test("ignores stale runtime tick revisions", () => {
    useEngineStore.setState({ lastRevision: 10, tick: 10, simulationTime: 10 });

    useEngineStore.getState().applyTick({
      type: "runtime:tick",
      revision: 9,
      tick: 11,
      simulationTime: 11,
      delta: [],
      assetCount: 1,
      metrics: {
        core: {
          memberValueCount: 1,
          quarantinedAssetCount: 0,
          engineErrorsCount: 0,
          tickOverrunsCount: 0,
          circuitBreakerTripsCount: 0,
          uptimeMs: 100,
          actualTicksPerSecond: 1,
        },
        adapters: [],
      },
    });

    expect(useEngineStore.getState().tick).toBe(10);
    expect(useEngineStore.getState().lastRevision).toBe(10);
  });

  test("applies metrics-only ticks when revision advances", () => {
    useEngineStore.setState({
      lastRevision: 10,
      tick: 10,
      simulationTime: 10,
      assetCount: 1,
      memberValueCount: 0,
      quarantinedAssetCount: 0,
      engineErrorsCount: 0,
      tickOverrunsCount: 0,
      circuitBreakerTripsCount: 0,
      tps: 1,
      uptimeMs: 100,
      adapterMetrics: [],
    });

    useEngineStore.getState().applyTick({
      type: "runtime:tick",
      revision: 11,
      tick: 10,
      simulationTime: 10,
      delta: [],
      assetCount: 1,
      metrics: {
        core: {
          memberValueCount: 2,
          quarantinedAssetCount: 1,
          engineErrorsCount: 3,
          tickOverrunsCount: 4,
          circuitBreakerTripsCount: 5,
          uptimeMs: 200,
          actualTicksPerSecond: 2,
        },
        adapters: [
          {
            name: "mqtt",
            metrics: {
              connected: true,
              messagesPublished: 10,
              messagesAttempted: 11,
              messagesFiltered: 1,
              errorsCount: 0,
              lastPublishMs: 4,
            },
          },
        ],
      },
    });

    const state = useEngineStore.getState();
    expect(state.lastRevision).toBe(11);
    expect(state.tick).toBe(10);
    expect(state.memberValueCount).toBe(2);
    expect(state.quarantinedAssetCount).toBe(1);
    expect(state.engineErrorsCount).toBe(3);
    expect(state.tickOverrunsCount).toBe(4);
    expect(state.circuitBreakerTripsCount).toBe(5);
    expect(state.uptimeMs).toBe(200);
    expect(state.tps).toBe(2);
    expect(state.adapterMetrics[0]?.name).toBe("mqtt");
  });

  test("ignores stale runtime event revisions", () => {
    useEngineStore.setState({
      lastRevision: 10,
      events: [],
      engineState: "running",
    });

    useEngineStore
      .getState()
      .applyEvent({ kind: "engine:state", from: "running", to: "paused" }, 9);

    expect(useEngineStore.getState().engineState).toBe("running");
    expect(useEngineStore.getState().events).toEqual([]);
    expect(useEngineStore.getState().lastRevision).toBe(10);
  });

  test("same-revision runtime snapshots require explicit opt-in", () => {
    useEngineStore.getState().replaceRuntime(createRuntimeSnapshot(10, "pump-001"));
    useEngineStore.getState().replaceRuntime(createRuntimeSnapshot(10, "pump-002"));

    expect(useEngineStore.getState().assets[0]?.id).toBe("pump-001");

    useEngineStore
      .getState()
      .replaceRuntime(createRuntimeSnapshot(10, "pump-002"), { allowSameRevision: true });

    expect(useEngineStore.getState().assets[0]?.id).toBe("pump-002");
    expect(useEngineStore.getState().lastRevision).toBe(10);
  });

  test("revision rewind runtime snapshots require explicit opt-in", () => {
    useEngineStore.getState().replaceRuntime(createRuntimeSnapshot(10, "pump-001"));
    useEngineStore.getState().markConnection("reconnecting");
    useEngineStore.getState().replaceRuntime(createRuntimeSnapshot(2, "pump-002"));

    expect(useEngineStore.getState().assets[0]?.id).toBe("pump-001");
    expect(useEngineStore.getState().connectionState).toBe("reconnecting");

    useEngineStore
      .getState()
      .replaceRuntime(createRuntimeSnapshot(2, "pump-002"), { allowRevisionRewind: true });

    expect(useEngineStore.getState().assets[0]?.id).toBe("pump-002");
    expect(useEngineStore.getState().lastRevision).toBe(2);
    expect(useEngineStore.getState().connectionState).toBe("live");
  });

  test("accepted ticks preserve reconnecting state until a snapshot arrives", () => {
    const adapterMetrics = [];
    useEngineStore.setState({
      connectionState: "reconnecting",
      reconnectAttempts: 2,
      fatalError: "old error",
      lastRevision: 10,
      tick: 10,
      simulationTime: 10,
      assetCount: 1,
      memberValueCount: 0,
      quarantinedAssetCount: 0,
      engineErrorsCount: 0,
      tickOverrunsCount: 0,
      circuitBreakerTripsCount: 0,
      tps: 1,
      uptimeMs: 100,
      adapterMetrics,
    });

    useEngineStore.getState().applyTick({
      type: "runtime:tick",
      revision: 11,
      tick: 10,
      simulationTime: 10,
      delta: [],
      assetCount: 1,
      metrics: {
        core: {
          memberValueCount: 0,
          quarantinedAssetCount: 0,
          engineErrorsCount: 0,
          tickOverrunsCount: 0,
          circuitBreakerTripsCount: 0,
          uptimeMs: 100,
          actualTicksPerSecond: 1,
        },
        adapters: adapterMetrics,
      },
    });

    const state = useEngineStore.getState();
    expect(state.connectionState).toBe("reconnecting");
    expect(state.reconnectAttempts).toBe(2);
    expect(state.fatalError).toBe("old error");
    expect(state.lastTickReceivedAt).toBeGreaterThan(0);
    expect(state.lastRevision).toBe(11);
  });
});
