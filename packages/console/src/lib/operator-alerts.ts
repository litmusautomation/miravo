export type OperatorAlertSeverity = "critical" | "warning";
export type OperatorAlertStatus = "active" | "cleared";
export type OperatorAlertKind =
  | "engine-stalled"
  | "engine-stopped"
  | "active-faults-present"
  | "throughput-collapse"
  | "adapter-disconnected"
  | "adapter-saturated"
  | "adapter-queue-buildup"
  | "adapter-publish-failure-burst"
  | "fault-burst"
  | "circuit-breaker-tripped"
  | "tick-overrun-burst"
  | "engine-error-burst"
  | "quarantine-increase";

export interface OperatorAlertInput {
  readonly dedupeKey: string;
  readonly kind: OperatorAlertKind;
  readonly severity: OperatorAlertSeverity;
  readonly title: string;
  readonly summary: string;
  readonly sourceLabel: string;
  readonly thresholdLabel: string;
  readonly metricLabel: string;
  readonly href: string;
  readonly eventHref?: string;
}

export interface OperatorAlert extends OperatorAlertInput {
  readonly id: string;
  readonly status: OperatorAlertStatus;
  readonly startedAt: number;
  readonly lastUpdatedAt: number;
  readonly clearedAt?: number;
}

const MAX_RECENT_ALERTS = 24;
const RECENT_ALERT_RETENTION_MS = 5 * 60_000;

function alertStatusRank(status: OperatorAlertStatus): number {
  switch (status) {
    case "active":
      return 0;
    case "cleared":
      return 1;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function sortAlerts(alerts: readonly OperatorAlert[]): OperatorAlert[] {
  return [...alerts].sort((a, b) => {
    const statusDelta = alertStatusRank(a.status) - alertStatusRank(b.status);
    if (statusDelta !== 0) return statusDelta;
    return b.lastUpdatedAt - a.lastUpdatedAt;
  });
}

function clearedAlertTimestamp(alert: OperatorAlert): number {
  return alert.clearedAt ?? 0;
}

function trimAlerts(alerts: readonly OperatorAlert[]): OperatorAlert[] {
  const active = alerts.filter((alert) => alert.status === "active");
  const cleared = alerts
    .filter((alert) => alert.status === "cleared")
    .sort((a, b) => clearedAlertTimestamp(b) - clearedAlertTimestamp(a))
    .slice(0, MAX_RECENT_ALERTS);
  return sortAlerts([...active, ...cleared]);
}

function hasAlertInputChanged(current: OperatorAlert, next: OperatorAlertInput): boolean {
  return (
    current.dedupeKey !== next.dedupeKey ||
    current.kind !== next.kind ||
    current.severity !== next.severity ||
    current.title !== next.title ||
    current.summary !== next.summary ||
    current.sourceLabel !== next.sourceLabel ||
    current.thresholdLabel !== next.thresholdLabel ||
    current.metricLabel !== next.metricLabel ||
    current.href !== next.href ||
    current.eventHref !== next.eventHref
  );
}

export function upsertOperatorAlert(
  alerts: readonly OperatorAlert[],
  input: OperatorAlertInput,
  now: number,
): OperatorAlert[] {
  const activeIndex = alerts.findIndex(
    (alert) => alert.dedupeKey === input.dedupeKey && alert.status !== "cleared",
  );

  if (activeIndex >= 0) {
    const current = alerts.at(activeIndex);
    if (!current) return trimAlerts(alerts);
    if (!hasAlertInputChanged(current, input)) {
      return alerts as OperatorAlert[];
    }
    const next: OperatorAlert = {
      ...current,
      ...input,
      status: current.status,
      lastUpdatedAt: now,
      ...(current.clearedAt !== undefined ? { clearedAt: current.clearedAt } : {}),
    };
    return trimAlerts(alerts.map((alert, index) => (index === activeIndex ? next : alert)));
  }

  const next: OperatorAlert = {
    ...input,
    id: `${input.dedupeKey}:${now}`,
    status: "active",
    startedAt: now,
    lastUpdatedAt: now,
  };
  return trimAlerts([next, ...alerts]);
}

export function clearOperatorAlert(
  alerts: readonly OperatorAlert[],
  dedupeKey: string,
  now: number,
): OperatorAlert[] {
  return trimAlerts(
    alerts.map((alert) => {
      if (alert.dedupeKey !== dedupeKey || alert.status === "cleared") {
        return alert;
      }
      return {
        ...alert,
        status: "cleared",
        clearedAt: now,
        lastUpdatedAt: now,
      };
    }),
  );
}

export function dismissOperatorAlert(
  alerts: readonly OperatorAlert[],
  alertId: string,
): OperatorAlert[] {
  return sortAlerts(alerts.filter((alert) => alert.id !== alertId));
}

export function clearRecentOperatorAlerts(alerts: readonly OperatorAlert[]): OperatorAlert[] {
  return sortAlerts(alerts.filter((alert) => alert.status === "active"));
}

export function pruneExpiredRecentOperatorAlerts(
  alerts: readonly OperatorAlert[],
  now: number,
  maxAgeMs = RECENT_ALERT_RETENTION_MS,
): OperatorAlert[] {
  const nextAlerts = alerts.filter(
    (alert) =>
      alert.status !== "cleared" ||
      alert.clearedAt === undefined ||
      now - alert.clearedAt < maxAgeMs,
  );
  return nextAlerts.length === alerts.length ? (alerts as OperatorAlert[]) : sortAlerts(nextAlerts);
}

export function selectActiveAlerts(alerts: readonly OperatorAlert[]): OperatorAlert[] {
  return sortAlerts(alerts.filter((alert) => alert.status === "active"));
}

export function selectRecentAlerts(alerts: readonly OperatorAlert[]): OperatorAlert[] {
  return alerts
    .filter((alert) => alert.status === "cleared")
    .sort((a, b) => clearedAlertTimestamp(b) - clearedAlertTimestamp(a));
}

export function selectTopCriticalAlert(alerts: readonly OperatorAlert[]): OperatorAlert | null {
  return selectActiveAlerts(alerts).find((alert) => alert.severity === "critical") ?? null;
}

export function countActiveAlerts(alerts: readonly OperatorAlert[]): number {
  return alerts.filter((alert) => alert.status === "active").length;
}

export function formatAlertAge(at: number, now = Date.now()): string {
  const deltaMs = Math.max(0, now - at);
  const deltaSeconds = Math.floor(deltaMs / 1_000);
  if (deltaSeconds < 60) return "now";
  const deltaMinutes = Math.floor(deltaSeconds / 60);
  if (deltaMinutes < 60) return `${deltaMinutes}m ago`;
  const deltaHours = Math.floor(deltaMinutes / 60);
  if (deltaHours < 24) return `${deltaHours}h ago`;
  const deltaDays = Math.floor(deltaHours / 24);
  return `${deltaDays}d ago`;
}
