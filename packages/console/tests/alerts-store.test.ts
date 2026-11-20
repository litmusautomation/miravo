import { afterEach, describe, expect, test } from "bun:test";
import { useAlertsStore } from "../src/stores/alerts-store.ts";

const baseInput = {
  dedupeKey: "fault-burst",
  kind: "fault-burst" as const,
  severity: "warning" as const,
  title: "Fault burst detected",
  summary: "Fault trigger rate exceeded threshold.",
  sourceLabel: "Assets",
  thresholdLabel: ">= 5 faults / 90s",
  metricLabel: "5 faults / 90s",
  href: "/events",
  eventHref: "/events?kind=fault-triggered",
};

afterEach(() => {
  useAlertsStore.getState().reset();
});

describe("alerts store", () => {
  test("dismiss suppresses reactivation until condition clears", () => {
    const store = useAlertsStore.getState();

    store.activateAlert(baseInput, 1_000);
    const created = useAlertsStore
      .getState()
      .alerts.find((alert) => alert.dedupeKey === baseInput.dedupeKey);
    expect(created).toBeDefined();
    if (!created) {
      throw new Error("Expected alert to exist");
    }

    store.dismissAlert(created.id);

    expect(useAlertsStore.getState().alerts).toHaveLength(0);

    store.activateAlert(baseInput, 2_000);
    expect(useAlertsStore.getState().alerts).toHaveLength(0);

    store.clearAlert(baseInput.dedupeKey, 2_500);
    store.activateAlert(baseInput, 3_000);

    expect(useAlertsStore.getState().alerts[0]).toMatchObject({
      dedupeKey: baseInput.dedupeKey,
      status: "active",
      startedAt: 3_000,
    });
  });

  test("pruneExpiredAlerts removes cleared history after five minutes", () => {
    const store = useAlertsStore.getState();

    store.activateAlert(baseInput, 1_000);
    store.clearAlert(baseInput.dedupeKey, 2_000);

    expect(useAlertsStore.getState().alerts).toHaveLength(1);

    store.pruneExpiredAlerts(2_000 + 5 * 60_000);

    expect(useAlertsStore.getState().alerts).toHaveLength(0);
  });
});
