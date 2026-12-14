import type { QueryClient } from "@tanstack/react-query";
import { dehydrate, hydrate } from "@tanstack/react-query";
import { queryKeys } from "./query-keys.ts";

const PERSISTENCE_KEY = "miravo:query-cache:v2";
const MAX_AGE_MS = 5 * 60_000;
const TARGETS_KEY_PREFIX = queryKeys.integrations.targets();
const BOOTSTRAP_QUERY_KEY = "bootstrap";
let persistenceEnabled = true;

interface PersistedPayload {
  readonly timestamp: number;
  readonly state: ReturnType<typeof dehydrate>;
}

function restoreQueryCache(client: QueryClient): void {
  try {
    const raw = sessionStorage.getItem(PERSISTENCE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return;
    const payload = parsed as PersistedPayload;
    if (typeof payload.timestamp !== "number") return;
    if (Date.now() - payload.timestamp > MAX_AGE_MS) {
      sessionStorage.removeItem(PERSISTENCE_KEY);
      return;
    }
    hydrate(client, payload.state);
  } catch {
    // Best-effort — corrupt data is simply ignored.
  }
}

function persistQueryCache(client: QueryClient): void {
  try {
    const state = dehydrate(client, {
      shouldDehydrateQuery: (query) =>
        query.state.status === "success" &&
        query.queryKey[0] !== BOOTSTRAP_QUERY_KEY &&
        query.queryKey[0] !== queryKeys.floor.detroitPresenter()[0] &&
        !(
          query.queryKey[0] === TARGETS_KEY_PREFIX[0] && query.queryKey[1] === TARGETS_KEY_PREFIX[1]
        ),
    });
    const payload: PersistedPayload = { timestamp: Date.now(), state };
    sessionStorage.setItem(PERSISTENCE_KEY, JSON.stringify(payload));
  } catch {
    // Best-effort — quota exceeded is silently ignored.
  }
}

function subscribePersistence(client: QueryClient): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = client.getQueryCache().subscribe(() => {
    if (!persistenceEnabled) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (!persistenceEnabled) return;
      persistQueryCache(client);
    }, 500);
  });
  return () => {
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}

function clearPersistedQueryCache(): void {
  try {
    sessionStorage.removeItem(PERSISTENCE_KEY);
  } catch {
    // Unavailable — non-critical
  }
}

function enablePersistence(): void {
  persistenceEnabled = true;
}

function disablePersistence(): void {
  persistenceEnabled = false;
}

export {
  clearPersistedQueryCache,
  disablePersistence,
  enablePersistence,
  restoreQueryCache,
  subscribePersistence,
};
