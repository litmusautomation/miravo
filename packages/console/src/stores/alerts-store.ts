import { create } from "zustand";
import {
  clearOperatorAlert,
  clearRecentOperatorAlerts,
  dismissOperatorAlert,
  type OperatorAlert,
  type OperatorAlertInput,
  pruneExpiredRecentOperatorAlerts,
  upsertOperatorAlert,
} from "@/lib/operator-alerts";

interface AlertsState {
  readonly alerts: readonly OperatorAlert[];
  readonly suppressedDedupeKeys: ReadonlySet<string>;
  activateAlert: (input: OperatorAlertInput, now?: number) => void;
  clearAlert: (dedupeKey: string, now?: number) => void;
  dismissAlert: (alertId: string) => void;
  clearRecentAlerts: () => void;
  pruneExpiredAlerts: (now?: number) => void;
  reset: () => void;
}

const useAlertsStore = create<AlertsState>((set) => ({
  alerts: [],
  suppressedDedupeKeys: new Set<string>(),
  activateAlert: (input, now = Date.now()) => {
    set((state) => {
      if (state.suppressedDedupeKeys.has(input.dedupeKey)) {
        return state;
      }
      return {
        alerts: pruneExpiredRecentOperatorAlerts(
          upsertOperatorAlert(state.alerts, input, now),
          now,
        ),
      };
    });
  },
  clearAlert: (dedupeKey, now = Date.now()) => {
    set((state) => {
      const nextAlerts = pruneExpiredRecentOperatorAlerts(
        clearOperatorAlert(state.alerts, dedupeKey, now),
        now,
      );
      if (!state.suppressedDedupeKeys.has(dedupeKey)) {
        return { alerts: nextAlerts };
      }
      const nextSuppressed = new Set(state.suppressedDedupeKeys);
      nextSuppressed.delete(dedupeKey);
      return { alerts: nextAlerts, suppressedDedupeKeys: nextSuppressed };
    });
  },
  dismissAlert: (alertId) => {
    set((state) => {
      const alert = state.alerts.find((candidate) => candidate.id === alertId);
      if (!alert) return state;
      const now = Date.now();
      const nextSuppressed = new Set(state.suppressedDedupeKeys);
      nextSuppressed.add(alert.dedupeKey);
      return {
        alerts: pruneExpiredRecentOperatorAlerts(dismissOperatorAlert(state.alerts, alertId), now),
        suppressedDedupeKeys: nextSuppressed,
      };
    });
  },
  clearRecentAlerts: () => {
    set((state) => ({ alerts: clearRecentOperatorAlerts(state.alerts) }));
  },
  pruneExpiredAlerts: (now = Date.now()) => {
    set((state) => {
      const nextAlerts = pruneExpiredRecentOperatorAlerts(state.alerts, now);
      return nextAlerts === state.alerts ? state : { alerts: nextAlerts };
    });
  },
  reset: () => {
    set({ alerts: [], suppressedDedupeKeys: new Set<string>() });
  },
}));

export { useAlertsStore };
