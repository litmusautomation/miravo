import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { observationQuality, replayRecording } from "./recording.ts";

const health = {
  startedMs: 0,
  heartbeatMs: 1000,
  lastHeartbeatMs: 9000,
  read: { observedMs: 1000, good: true },
};

test("a pump heartbeat cannot refresh a failed conveyor subscription", async () => {
  const source = await Bun.file(join(import.meta.dir, "../le-setup/le-template.json")).json();
  const { signals } = buildCatalog(source, {
    runId: crypto.randomUUID(),
    startedAt: "2026-01-01T00:00:00Z",
    clock: "live",
  });
  const pump = signals.find((s) => s.asset === "pump-coolant" && s.signal === "elapsed_s");
  const conveyor = signals.find(
    (s) => s.asset === "conveyor-inspect" && s.signal === "motor_current",
  );
  if (!pump || !conveyor) throw new Error("Missing Detroit MQTT routes");
  const check = {
    ...conveyor,
    startedMs: 0,
    read: { observedMs: 1000, good: true },
    lastHeartbeatMs: 9000,
    heartbeatRoute: pump.route,
  };
  expect(check.heartbeatMs).toBeNull();
  expect(observationQuality(check, 9000)).toBe("unknown");
  expect(observationQuality({ ...check, lastHeartbeatMs: null }, 9000)).toBe("unknown");
  expect(observationQuality({ ...check, read: null }, 9000)).toBe("unknown");
  expect(observationQuality({ ...check, ...pump }, 9000)).toBe("good");
  const subscription = { route: conveyor.route, observedMs: 8000, good: false, intervalMs: null };
  expect(observationQuality({ ...check, subscription }, 9000)).toBe("stale");
  const recovered = { ...check, subscription, read: { observedMs: 9000, good: true } };
  expect(observationQuality(recovered, 9000)).toBe("good");
  expect(observationQuality(recovered, 9001)).toBe("unknown");
  const probe = { ...subscription, good: true, intervalMs: 2000 };
  expect(
    observationQuality({ ...check, subscription: { ...probe, route: pump.route } }, 9000),
  ).toBe("unknown");
  const subscribedPump = {
    ...check,
    ...pump,
    subscription: { ...probe, route: pump.route, observedMs: 11999 },
  };
  expect(observationQuality(subscribedPump, 11999)).toBe("good");
  expect(observationQuality(subscribedPump, 12000)).toBe("stale");
  const monitored = { ...check, subscription: probe };
  expect(observationQuality(monitored, 13999)).toBe("good");
  expect(observationQuality(monitored, 14000)).toBe("stale");
  expect(observationQuality({ ...monitored, read: null }, 14000)).toBe("missing");
  expect(() =>
    observationQuality({ ...check, subscription: { ...probe, intervalMs: 0 } }, 9000),
  ).toThrow(/interval/);
  expect(() =>
    observationQuality({ ...check, subscription: { ...probe, observedMs: 9001 } }, 9000),
  ).toThrow(/time/);
});

test("observer startup does not refresh a cached reading", () => {
  expect(observationQuality({ ...health, startedMs: 10000, lastHeartbeatMs: null }, 10500)).toBe(
    "stale",
  );
});

test("invalid clocks cannot hide behind a newer valid time", () => {
  for (const change of [
    { startedMs: NaN },
    { startedMs: 10001 },
    { lastHeartbeatMs: -Infinity },
    { read: { observedMs: -Infinity, good: true } },
  ]) {
    expect(() => observationQuality({ ...health, ...change }, 10000)).toThrow(/time/);
  }
});

test("replay rejects transitions outside the run catalog", async () => {
  const data = await Bun.file(join(import.meta.dir, "../fixtures/synthetic-v1.json")).json();
  data.transitions[0].asset = "press-typo";
  expect(() => replayRecording(data, "fixture")).toThrow(/catalog/);
});
