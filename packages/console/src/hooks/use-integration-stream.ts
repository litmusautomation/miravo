import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorDescription, getErrorMessage } from "@/lib/get-error-message";
import type {
  SSEAcceptedEvent,
  SSECancelledEvent,
  SSECompleteEvent,
  SSEEvent,
  SSELogEvent,
  SSEPhaseEvent,
  SSEResourceEvent,
  SSERetryingEvent,
  SSEStartedEvent,
  StreamApplyRequest,
  StreamCleanupRequest,
} from "@/lib/integration-api";
import {
  cancelIntegrationOperation,
  streamIntegrationApply,
  streamIntegrationCleanup,
} from "@/lib/integration-api";
import { queryKeys } from "@/lib/query-keys";

export interface ResourceEntry {
  readonly name: string;
  readonly action: string;
  readonly status: "pending" | "success" | "failed";
  readonly error?: string | undefined;
}

export interface PhaseState {
  readonly name: string;
  readonly total: number;
  readonly resources: readonly ResourceEntry[];
  readonly status: "pending" | "active" | "done";
}

export interface OperationState {
  readonly operationId: string;
  readonly type: "apply" | "cleanup";
  readonly label: string;
  readonly targetLabel: string;
  readonly totalPlanned: number;
  readonly phases: readonly PhaseState[];
  readonly applied: number;
  readonly failed: number;
  readonly status: "running" | "complete" | "cancelled" | "error";
  readonly duration?: number | undefined;
  readonly error?: string | undefined;
  readonly startedAt: number;
  readonly attempt?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly retryPending?: boolean | undefined;
  readonly retryDelayMs?: number | undefined;
}

export interface OperationLogEntry extends SSELogEvent {
  readonly id: string;
}

type StreamStatus = "idle" | "running" | "complete" | "error";

interface IntegrationStreamState {
  readonly status: StreamStatus;
  readonly operation: OperationState | null;
  readonly error: string | null;
  readonly logs: readonly OperationLogEntry[];
  readonly cancelRequested: boolean;
}

interface IntegrationStreamActions {
  startApply(req: StreamApplyRequest): void;
  startCleanup(req: StreamCleanupRequest): void;
  reset(): void;
  cancel(): Promise<void>;
}

const INITIAL_STATE: IntegrationStreamState = {
  status: "idle",
  operation: null,
  error: null,
  logs: [],
  cancelRequested: false,
};

const MAX_STREAM_LOGS = 200;

export function useIntegrationStream(): IntegrationStreamState & IntegrationStreamActions {
  const [state, setState] = useState<IntegrationStreamState>(INITIAL_STATE);
  const abortRef = useRef<AbortController | null>(null);
  const logSequenceRef = useRef(0);
  const queryClient = useQueryClient();
  const runIdRef = useRef(0);

  const handleError = useCallback((err: Error) => {
    const message = getErrorMessage(err, "Integration operation failed.");
    const description = getErrorDescription(err);
    const error = description ? `${message} ${description}` : message;
    setState((prev) => ({
      ...prev,
      status: "error",
      cancelRequested: false,
      error,
      operation: prev.operation ? { ...prev.operation, status: "error", error } : null,
    }));
  }, []);

  const handleEvent = useCallback(
    (evt: SSEEvent) => {
      switch (evt.event) {
        case "accepted":
          handleAccepted(evt.data, setState);
          break;
        case "log":
          handleLog({ ...evt.data, id: `log-${logSequenceRef.current++}` }, setState);
          break;
        case "started":
          handleStarted(evt.data, setState);
          break;
        case "phase":
          handlePhase(evt.data, setState);
          break;
        case "resource":
          handleResource(evt.data, setState);
          break;
        case "complete":
          handleComplete(evt.data, setState);
          break;
        case "cancelled":
          handleCancelled(evt.data, setState);
          break;
        case "retrying":
          handleRetrying(evt.data, setState);
          break;
        case "error":
          handleError(new Error(evt.data.message));
          break;
      }
    },
    [handleError],
  );

  const startApply = useCallback(
    (req: StreamApplyRequest) => {
      const runId = ++runIdRef.current;
      abortRef.current?.abort();
      logSequenceRef.current = 0;
      setState({
        status: "running",
        operation: null,
        error: null,
        logs: [],
        cancelRequested: false,
      });
      const controller = streamIntegrationApply(
        req,
        (event) => {
          if (runIdRef.current !== runId) return;
          handleEvent(event);
          if (isTerminalEvent(event)) {
            void queryClient.invalidateQueries({ queryKey: queryKeys.integrations.targets() });
            void queryClient.invalidateQueries({ queryKey: queryKeys.integrations.operations() });
            abortRef.current?.abort();
            abortRef.current = null;
          }
        },
        (error) => {
          if (runIdRef.current !== runId) return;
          abortRef.current = null;
          handleError(error);
        },
      );
      abortRef.current = controller;
    },
    [handleEvent, handleError, queryClient],
  );

  const startCleanup = useCallback(
    (req: StreamCleanupRequest) => {
      const runId = ++runIdRef.current;
      abortRef.current?.abort();
      logSequenceRef.current = 0;
      setState({
        status: "running",
        operation: null,
        error: null,
        logs: [],
        cancelRequested: false,
      });
      const controller = streamIntegrationCleanup(
        req,
        (event) => {
          if (runIdRef.current !== runId) return;
          handleEvent(event);
          if (isTerminalEvent(event)) {
            void queryClient.invalidateQueries({ queryKey: queryKeys.integrations.operations() });
            abortRef.current?.abort();
            abortRef.current = null;
          }
        },
        (error) => {
          if (runIdRef.current !== runId) return;
          abortRef.current = null;
          handleError(error);
        },
      );
      abortRef.current = controller;
    },
    [handleEvent, handleError, queryClient],
  );

  const reset = useCallback(() => {
    runIdRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    setState(INITIAL_STATE);
  }, []);

  const cancel = useCallback(async () => {
    const operationId = state.operation?.operationId;
    if (!operationId || state.status !== "running" || state.cancelRequested) return;

    setState((prev) => markCancelRequested(prev, operationId));
    try {
      const accepted = await cancelIntegrationOperation(operationId);
      if (!accepted) {
        handleError(new Error("Operation finished before cancellation was accepted."));
      }
    } catch (error) {
      handleError(error instanceof Error ? error : new Error("Cancellation failed."));
    }
  }, [state.operation?.operationId, state.status, state.cancelRequested, handleError]);

  useEffect(() => {
    return () => {
      runIdRef.current++;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  return { ...state, startApply, startCleanup, reset, cancel };
}

export type IntegrationStreamApi = ReturnType<typeof useIntegrationStream>;

function handleAccepted(
  data: SSEAcceptedEvent,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => ({
    ...prev,
    status: "running",
    cancelRequested: false,
    error: null,
    operation: {
      operationId: data.operationId,
      type: data.type,
      label:
        data.templateId ??
        data.assetId ??
        (data.type === "apply" ? "Preparing apply" : "Preparing cleanup"),
      targetLabel: data.targetId ?? "Resolving target",
      totalPlanned: 0,
      phases: [],
      applied: 0,
      failed: 0,
      status: "running",
      startedAt: Date.now(),
    },
  }));
}

function labelFromStartedEvent(data: SSEStartedEvent): string {
  return data.templateId ?? data.assetId ?? "unknown";
}

function handleLog(
  data: OperationLogEntry,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => ({
    ...prev,
    logs: [...prev.logs, data].slice(-MAX_STREAM_LOGS),
  }));
}

function handleStarted(
  data: SSEStartedEvent,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => ({
    ...prev,
    status: "running",
    cancelRequested: false,
    error: null,
    operation: {
      operationId: data.operationId,
      type: data.type,
      label: labelFromStartedEvent(data),
      targetLabel: data.targetLabel,
      totalPlanned: data.totalPlanned,
      phases: [],
      applied: 0,
      failed: 0,
      status: "running",
      startedAt: Date.now(),
      attempt: data.attempt,
      maxAttempts: data.maxAttempts,
    },
  }));
}

function handlePhase(
  data: SSEPhaseEvent,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => {
    if (!isCurrentOperation(prev, data.operationId)) return prev;
    const afterDone = prev.operation.phases.map((p) =>
      p.status === "active" ? { ...p, status: "done" as const } : p,
    );
    const existingIdx = afterDone.findIndex((p) => p.name === data.phase);
    const phases =
      existingIdx >= 0
        ? afterDone.map((p, i) =>
            i === existingIdx ? { ...p, status: "active" as const, total: data.total } : p,
          )
        : [
            ...afterDone,
            { name: data.phase, total: data.total, resources: [], status: "active" as const },
          ];
    return {
      ...prev,
      operation: {
        ...prev.operation,
        phases,
      },
    };
  });
}

function handleResource(
  data: SSEResourceEvent,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => {
    if (!isCurrentOperation(prev, data.operationId)) return prev;
    const entry: ResourceEntry = {
      name: data.name,
      action: data.action,
      status: data.status,
      error: data.error,
    };
    const phases = prev.operation.phases.map((p) =>
      p.name === data.phase && p.status === "active"
        ? { ...p, resources: [...p.resources, entry] }
        : p,
    );
    return {
      ...prev,
      operation: {
        ...prev.operation,
        phases,
        applied:
          prev.operation.applied + (data.status === "success" && data.action !== "noop" ? 1 : 0),
        failed: prev.operation.failed + (data.status === "failed" ? 1 : 0),
      },
    };
  });
}

function handleComplete(
  data: SSECompleteEvent,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => {
    if (!isCurrentOperation(prev, data.operationId)) return prev;
    const phases = prev.operation.phases.map((p) =>
      p.status === "active" ? { ...p, status: "done" as const } : p,
    );
    return {
      ...prev,
      status: "complete",
      cancelRequested: false,
      error: null,
      operation: {
        ...prev.operation,
        phases,
        applied: data.applied ?? data.deleted ?? 0,
        failed: data.failed,
        duration: data.duration,
        status: "complete",
      },
    };
  });
}

function markCancelRequested(
  state: IntegrationStreamState,
  operationId: string,
): IntegrationStreamState {
  if (!isCurrentOperation(state, operationId) || state.status !== "running") return state;
  return {
    ...state,
    cancelRequested: true,
  };
}

function handleCancelled(
  data: SSECancelledEvent,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => {
    if (!isCurrentOperation(prev, data.operationId)) return prev;
    const phases = prev.operation.phases.map((p) =>
      p.status === "active" ? { ...p, status: "done" as const } : p,
    );
    return {
      ...prev,
      status: "complete",
      cancelRequested: false,
      error: null,
      operation: {
        ...prev.operation,
        phases,
        applied: data.applied ?? data.deleted ?? 0,
        failed: data.failed,
        duration: data.duration,
        status: "cancelled",
      },
    };
  });
}

function handleRetrying(
  data: SSERetryingEvent,
  setState: React.Dispatch<React.SetStateAction<IntegrationStreamState>>,
): void {
  setState((prev) => {
    if (!isCurrentOperation(prev, data.operationId)) return prev;
    return {
      ...prev,
      status: "running",
      cancelRequested: false,
      error: null,
      operation: {
        ...prev.operation,
        status: "running",
        retryPending: true,
        retryDelayMs: data.delayMs,
        attempt: data.attempt,
        maxAttempts: data.maxAttempts,
        error: data.error,
        applied: 0,
        failed: 0,
        phases: [],
      },
    };
  });
}

function isCurrentOperation(
  state: IntegrationStreamState,
  operationId: string,
): state is IntegrationStreamState & { readonly operation: OperationState } {
  return state.operation?.operationId === operationId;
}

function isTerminalEvent(event: SSEEvent): boolean {
  return event.event === "complete" || event.event === "cancelled" || event.event === "error";
}
