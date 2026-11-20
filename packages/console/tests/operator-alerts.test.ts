import { describe, expect, test } from "bun:test";
import {
  clearOperatorAlert,
  clearRecentOperatorAlerts,
  countActiveAlerts,
  dismissOperatorAlert,
  formatAlertAge,
  pruneExpiredRecentOperatorAlerts,
  selectActiveAlerts,
  selectRecentAlerts,
  selectTopCriticalAlert,
  upsertOperatorAlert,
} from "../src/lib/operator-alerts.ts";

const baseInput = {
  dedupeKey: "engine-stalled",
  kind: "engine-stalled" as const,
  severity: "critical" as const,
  title: "Engine stalled",
  summary: "No tick received while running.",
  sourceLabel: "Engine",
  thresholdLabel: "> 2.0s without tick",
  metricLabel: "2.4s since last tick",
  href: "/control",
};

describe("operator alerts", () => {
  test("upsert deduplicates active alerts and preserves startedAt", () => {
    const created = upsertOperatorAlert([], baseInput, 1_000);
    const updated = upsertOperatorAlert(
      created,
      { ...baseInput, summary: "No tick received for 3.1s while running." },
      2_000,
    );

    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      dedupeKey: "engine-stalled",
      startedAt: 1_000,
      lastUpdatedAt: 2_000,
      summary: "No tick received for 3.1s while running.",
      status: "active",
    });
  });

  test("active count ignores cleared alerts", () => {
    const created = upsertOperatorAlert([], baseInput, 1_000);
    const cleared = clearOperatorAlert(created, baseInput.dedupeKey, 1_500);

    expect(countActiveAlerts(created)).toBe(1);
    expect(countActiveAlerts(cleared)).toBe(0);
  });

  test("identical upsert is stable and does not bump timestamps", () => {
    const created = upsertOperatorAlert([], baseInput, 1_000);
    const repeated = upsertOperatorAlert(created, baseInput, 2_000);

    expect(repeated).toBe(created);
    expect(repeated[0]).toMatchObject({
      lastUpdatedAt: 1_000,
      status: "active",
    });
  });

  test("clear moves an alert into recent history and reopening creates a new asset", () => {
    const created = upsertOperatorAlert([], baseInput, 1_000);
    const cleared = clearOperatorAlert(created, baseInput.dedupeKey, 2_000);
    const reopened = upsertOperatorAlert(cleared, baseInput, 3_000);

    expect(cleared[0]).toMatchObject({
      status: "cleared",
      clearedAt: 2_000,
    });
    expect(selectRecentAlerts(reopened)).toHaveLength(1);
    expect(reopened[0]?.status).toBe("active");
    expect(reopened[0]?.id).not.toBe(cleared[0]?.id);
  });

  test("top critical alert ignores cleared entries", () => {
    const critical = upsertOperatorAlert([], baseInput, 1_000);
    const warning = upsertOperatorAlert(
      critical,
      {
        dedupeKey: "adapter-disconnected:mqtt",
        kind: "adapter-disconnected",
        severity: "warning",
        title: "MQTT disconnected",
        summary: "MQTT is enabled but disconnected.",
        sourceLabel: "Adapter · MQTT",
        thresholdLabel: "connected === false",
        metricLabel: "connection lost",
        href: "/control",
      },
      1_500,
    );
    const cleared = clearOperatorAlert(warning, baseInput.dedupeKey, 2_000);

    expect(selectTopCriticalAlert(cleared)).toBeNull();
  });

  test("clear recent removes cleared history and keeps live alerts", () => {
    const active = upsertOperatorAlert([], baseInput, 1_000);
    const withRecent = clearOperatorAlert(active, baseInput.dedupeKey, 1_500);
    const reopened = upsertOperatorAlert(
      withRecent,
      {
        ...baseInput,
        dedupeKey: "adapter-disconnected:mqtt",
        kind: "adapter-disconnected",
        severity: "warning",
        title: "MQTT disconnected",
      },
      2_000,
    );

    const cleared = clearRecentOperatorAlerts(reopened);

    expect(selectRecentAlerts(cleared)).toHaveLength(0);
    expect(selectActiveAlerts(cleared).map((alert) => alert.dedupeKey)).toEqual([
      "adapter-disconnected:mqtt",
    ]);
  });

  test("top critical alert prefers the newest active critical alert", () => {
    const firstCritical = upsertOperatorAlert([], baseInput, 1_000);
    const bothCritical = upsertOperatorAlert(
      firstCritical,
      {
        dedupeKey: "adapter-publish-failure-burst:mqtt",
        kind: "adapter-publish-failure-burst",
        severity: "critical",
        title: "MQTT publish failures spiked",
        summary: "MQTT publish failures exceeded the critical threshold.",
        sourceLabel: "Adapter · MQTT",
        thresholdLabel: "> 5 failures / min",
        metricLabel: "7 failures / min",
        href: "/control",
      },
      1_500,
    );

    const olderActive = bothCritical.find((alert) => alert.dedupeKey === baseInput.dedupeKey);
    const newerCritical = bothCritical.find(
      (alert) => alert.dedupeKey === "adapter-publish-failure-burst:mqtt",
    );
    expect(olderActive).toBeDefined();
    expect(newerCritical).toBeDefined();
    if (!olderActive || !newerCritical) {
      throw new Error("Expected both critical alerts to exist");
    }

    expect(selectActiveAlerts(bothCritical).map((alert) => alert.id)).toEqual([
      newerCritical.id,
      olderActive.id,
    ]);
    expect(selectTopCriticalAlert(bothCritical)?.id).toBe(newerCritical.id);
  });

  test("dismiss removes active alerts immediately", () => {
    const created = upsertOperatorAlert([], baseInput, 1_000);
    const [createdAlert] = created;
    expect(createdAlert).toBeDefined();
    if (!createdAlert) {
      throw new Error("Expected an alert to be created");
    }

    const dismissed = dismissOperatorAlert(created, createdAlert.id);

    expect(selectActiveAlerts(dismissed)).toHaveLength(0);
    expect(selectRecentAlerts(dismissed)).toHaveLength(0);
  });

  test("expired cleared alerts are pruned after five minutes", () => {
    const created = upsertOperatorAlert([], baseInput, 1_000);
    const cleared = clearOperatorAlert(created, baseInput.dedupeKey, 2_000);
    const pruned = pruneExpiredRecentOperatorAlerts(cleared, 2_000 + 5 * 60_000);

    expect(selectRecentAlerts(pruned)).toHaveLength(0);
    expect(selectActiveAlerts(pruned)).toHaveLength(0);
  });

  test("cleared alerts reopen as active on recurrence", () => {
    const created = upsertOperatorAlert([], baseInput, 1_000);
    const resolved = clearOperatorAlert(created, baseInput.dedupeKey, 2_000);
    const reopened = upsertOperatorAlert(
      resolved,
      {
        ...baseInput,
        summary: "No tick received for 4.1s while running.",
      },
      3_000,
    );

    expect(reopened[0]).toMatchObject({
      status: "active",
      startedAt: 3_000,
      lastUpdatedAt: 3_000,
      summary: "No tick received for 4.1s while running.",
    });
    expect(reopened[0]?.clearedAt).toBeUndefined();
  });

  test("fresh relative age does not tick by the second", () => {
    expect(formatAlertAge(9_500, 10_000)).toBe("now");
    expect(formatAlertAge(10_000, 70_000)).toBe("1m ago");
  });
});
