import { afterEach, describe, expect, mock, test } from "bun:test";
import { onReconnectRequested, requestReconnect } from "../src/lib/ws-controller";

const subscriptions: Array<() => void> = [];

function subscribe(listener: () => void): () => void {
  const unsubscribe = onReconnectRequested(listener);
  subscriptions.push(unsubscribe);
  return unsubscribe;
}

afterEach(() => {
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
});

describe("ws-controller", () => {
  test("delivers reconnect requests to all listeners despite a throwing listener", () => {
    const a = mock(() => {});
    const b = mock(() => {});
    subscribe(a);
    subscribe(() => {
      throw new Error("boom");
    });
    subscribe(b);

    requestReconnect();

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  test("unsubscribe removes the listener", () => {
    const cb = mock(() => {});
    const unsubscribe = subscribe(cb);
    requestReconnect();
    expect(cb).toHaveBeenCalledTimes(1);

    unsubscribe();
    requestReconnect();
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
