type Listener = () => void;

const listeners = new Set<Listener>();

function onReconnectRequested(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function requestReconnect(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}

export { onReconnectRequested, requestReconnect };
