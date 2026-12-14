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
    ...health,
    protocol: "mqtt" as const,
    route: conveyor.route,
    heartbeatRoute: pump.route,
  };
  expect(observationQuality(check, 9000)).toBe("stale");
  expect(observationQuality({ ...check, heartbeatRoute: null }, 9000)).toBe("stale");
  expect(observationQuality({ ...check, heartbeatRoute: conveyor.route }, 9000)).toBe("good");
  expect(conveyor.heartbeatMs).toBeNull();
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
