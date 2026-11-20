import { isPidAlive, readDetachedRuntimeOrNull } from "../../lib/detached-runtime.ts";

export const DAEMON_PARENT_PID_ENV = "MIRAVO_DAEMON_PARENT_PID";

const PARENT_POLL_MS = 250;

/**
 * A detached child is only discoverable once its `start -d` parent writes the pointer. Until the
 * pointer names this child's processId, stay coupled to the parent: if the parent dies first, call
 * `onParentLost` (the child would otherwise run unmanaged and hold its ports). Returns a stop fn.
 */
export function watchDaemonParent(options: {
  readonly parentPid: number;
  readonly processId: string;
  readonly onParentLost: () => void;
  readonly intervalMs?: number;
}): () => void {
  let done = false;
  let checking = false;
  const finish = (): void => {
    done = true;
    clearInterval(timer);
  };
  const timer = setInterval(async () => {
    if (done || checking) return;
    checking = true;
    try {
      if ((await readDetachedRuntimeOrNull())?.processId === options.processId) return finish();
      if (isPidAlive(options.parentPid)) return;
      if ((await readDetachedRuntimeOrNull())?.processId === options.processId) return finish();
      finish();
      options.onParentLost();
    } finally {
      checking = false;
    }
  }, options.intervalMs ?? PARENT_POLL_MS);
  return finish;
}
