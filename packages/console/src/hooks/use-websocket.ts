import { WSMessageSchema } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { useCallback, useEffect, useRef } from "react";
import { BASE_URL } from "@/lib/api";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { onReconnectRequested } from "@/lib/ws-controller";
import { useEngineStore } from "@/stores/engine-store";

const INITIAL_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
const BACKOFF_MULTIPLIER = 2;
const RESYNC_DEBOUNCE_MS = 75;
const MAX_RECONNECT_ATTEMPTS_BEFORE_FATAL = 6;

const WS_CLOSE_AUTH_FAILURE = 4001;
/** Standard close code: policy violation — used by Bun for auth rejection. */
const WS_CLOSE_POLICY_VIOLATION = 1008;

function closeWithoutReconnect(ws: WebSocket | null): void {
  if (!ws) return;
  ws.onclose = null;
  ws.onmessage = null;
  ws.onopen = null;
  if (ws.readyState !== WebSocket.CLOSED) {
    ws.close();
  }
}

function resolveWebSocketUrl(apiBase: string, origin = window.location.origin): string {
  const url = new URL(apiBase.trim() || ADMIN_API_PREFIX, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/ws`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function useWebSocket(enabled = true) {
  const wsRef = useRef<WebSocket | null>(null);
  const backoffRef = useRef(INITIAL_RECONNECT_MS);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current === null) return;
    clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
  }, []);

  const clearResyncTimer = useCallback(() => {
    if (resyncTimerRef.current !== null) {
      clearTimeout(resyncTimerRef.current);
      resyncTimerRef.current = null;
    }
  }, []);

  const connect = useCallback(() => {
    const ws = new WebSocket(resolveWebSocketUrl(BASE_URL));

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      backoffRef.current = INITIAL_RECONNECT_MS;
      useEngineStore.getState().resetReconnectAttempts();
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) return;
      let payload: unknown;
      try {
        payload = JSON.parse(event.data as string) as unknown;
      } catch {
        return;
      }

      const parsed = WSMessageSchema.safeParse(payload);
      if (!parsed.success) return;
      const msg = parsed.data;

      const store = useEngineStore.getState();

      switch (msg.type) {
        case "runtime:snapshot":
          store.replaceRuntime(msg.snapshot, {
            allowRevisionRewind: true,
            allowSameRevision: true,
          });
          void queryClient.invalidateQueries({ queryKey: queryKeys.assets.all() });
          break;

        case "runtime:tick":
          store.applyTick(msg);
          break;

        case "runtime:event":
          store.applyEvent(msg.event, msg.revision);
          break;

        case "runtime:resync-required":
          store.markConnection("resyncing");
          if (resyncTimerRef.current === null) {
            resyncTimerRef.current = setTimeout(() => {
              resyncTimerRef.current = null;
              if (wsRef.current !== ws) return;
              wsRef.current = null;
              closeWithoutReconnect(ws);
              connect();
            }, RESYNC_DEBOUNCE_MS);
          }
          break;
      }
    };

    ws.onclose = (event) => {
      if (wsRef.current !== ws) return;
      clearResyncTimer();
      if (event.code === WS_CLOSE_AUTH_FAILURE || event.code === WS_CLOSE_POLICY_VIOLATION) {
        wsRef.current = null;
        useEngineStore.getState().markUnauthenticated();
        return;
      }

      const store = useEngineStore.getState();
      store.noteReconnectAttempt();
      const attempts = useEngineStore.getState().reconnectAttempts;

      if (attempts >= MAX_RECONNECT_ATTEMPTS_BEFORE_FATAL) {
        wsRef.current = null;
        store.markFatal(
          `Cannot reach the Miravo server after ${attempts} reconnect attempts. The process may have stopped, or the network between this browser and the server is down.`,
        );
        return;
      }

      if (
        store.connectionState === "booting" ||
        store.connectionState === "live" ||
        store.connectionState === "resyncing"
      ) {
        store.markConnection("reconnecting");
      }

      const delay = backoffRef.current;
      const jitter = delay * 0.3 * Math.random();
      backoffRef.current = Math.min(delay * BACKOFF_MULTIPLIER, MAX_RECONNECT_MS);

      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (wsRef.current === ws) {
          connect();
        }
      }, delay + jitter);
    };

    wsRef.current = ws;
    return ws;
  }, [clearResyncTimer]);

  const reconnectNow = useCallback(() => {
    clearReconnectTimer();
    clearResyncTimer();
    backoffRef.current = INITIAL_RECONNECT_MS;
    const existing = wsRef.current;
    wsRef.current = null;
    closeWithoutReconnect(existing);
    connect();
  }, [clearReconnectTimer, clearResyncTimer, connect]);

  useEffect(() => {
    if (!enabled) return;
    connect();
    const unsubscribe = onReconnectRequested(reconnectNow);
    return () => {
      unsubscribe();
      const toClose = wsRef.current;
      wsRef.current = null;
      clearReconnectTimer();
      clearResyncTimer();
      closeWithoutReconnect(toClose);
      useEngineStore.getState().markConnection("booting");
    };
  }, [clearReconnectTimer, clearResyncTimer, connect, enabled, reconnectNow]);

  return wsRef;
}

export { resolveWebSocketUrl, useWebSocket };
