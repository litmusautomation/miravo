import { z } from "zod";
import { type Observation, type Recording, recordingSchema, type Signal } from "./evidence.ts";

interface Check {
  observedMs: number;
  good: boolean;
}

interface Observer {
  startedMs: number;
  protocol?: Signal["protocol"];
  route?: string;
  heartbeatMs: Signal["heartbeatMs"];
  lastHeartbeatMs: number | null;
  heartbeatRoute?: string | null;
  read: Check | null;
  subscription?: Check & { route: string; intervalMs: number | null };
}

/** Use one observer clock. A subscription check needs its own actual schedule, not the value cadence.
 * Unknown means no current liveness proof; it is not a sample to write to a v1 recording. */
export function observationQuality(
  health: Observer,
  nowMs: number,
): Observation["quality"] | "unknown" {
  const { startedMs, heartbeatMs, lastHeartbeatMs, read, subscription, route } = health;
  const times = [startedMs, nowMs];
  if (read) times.push(read.observedMs);
  if (subscription) times.push(subscription.observedMs);
  if (lastHeartbeatMs !== null) times.push(lastHeartbeatMs);
  const intervals = [heartbeatMs, subscription?.intervalMs ?? null];
  if (
    intervals.some((ms) => ms !== null && (!Number.isSafeInteger(ms) || ms <= 0)) ||
    times.some((time) => !Number.isFinite(time) || time > nowMs)
  ) {
    throw new Error(
      "Use positive intervals or null and observation times through the current instant.",
    );
  }
  const mqtt = health.protocol === "mqtt";
  const probe = mqtt && route && subscription?.route === route ? subscription : undefined;
  const interval = heartbeatMs ?? probe?.intervalMs;
  if (!read) {
    if (probe && !probe.good) return "missing";
    if (!interval) return "unknown";
    return nowMs - startedMs >= interval * 3 ? "missing" : "warming";
  }
  if (!read.good) return "bad";
  let latest = read.observedMs;
  if (lastHeartbeatMs !== null && (!mqtt || (route && route === health.heartbeatRoute))) {
    latest = Math.max(latest, lastHeartbeatMs);
  }
  if (probe && probe.observedMs >= latest) {
    if (!probe.good) return "stale";
    if (heartbeatMs === null) latest = probe.observedMs;
  }
  if (!interval) return latest === nowMs ? "good" : "unknown";
  return nowMs - latest >= interval * 3 ? "stale" : "good";
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function utcKey(instant: string) {
  const seconds = instant.slice(0, 19);
  let end = instant.length - 1;
  while (end > 20 && instant[end - 1] === "0") end--;
  return seconds + instant.slice(20, end);
}

function arrival(a: { ingestedAt: string }, b: { ingestedAt: string }) {
  return (
    compare(utcKey(a.ingestedAt), utcKey(b.ingestedAt)) ||
    compare(JSON.stringify(a), JSON.stringify(b))
  );
}

/** Replay raw arrivals in [from, to) on the ingestion clock, including late and repeated messages. */
export function replayRecording(
  source: unknown,
  expectedClock: Recording["catalog"]["clock"],
  window?: { from: string; to: string },
) {
  const data = recordingSchema.parse(source);
  const { catalog } = data;
  if (catalog.clock !== expectedClock)
    throw new Error("Recording clock mismatch. Keep fixture, accelerated and live runs separate.");
  if (window) {
    const instant = z.iso.datetime();
    const from = utcKey(instant.parse(window.from));
    const to = utcKey(instant.parse(window.to));
    if (to < from) throw new Error("Set the replay end at or after its start.");
    const inside = ({ ingestedAt }: { ingestedAt: string }) => {
      const time = utcKey(ingestedAt);
      return time >= from && time < to;
    };
    data.observations = data.observations.filter(inside);
    data.transitions = data.transitions.filter(inside);
  }
  catalog.signals.sort(
    (a, b) => compare(a.path, b.path) || compare(a.asset, b.asset) || compare(a.signal, b.signal),
  );
  data.observations.sort(arrival);
  data.transitions.sort(arrival);
  const sha256 = new Bun.CryptoHasher("sha256")
    .update(`${JSON.stringify(data, null, 2)}\n`)
    .digest("hex");
  return { data, sha256 };
}

if (import.meta.main) {
  const [file, clock, from, to] = Bun.argv.slice(2);
  if (
    !file ||
    (clock !== "fixture" && clock !== "accelerated" && clock !== "live") ||
    ![4, 6].includes(Bun.argv.length)
  )
    throw new Error(
      "Usage: bun scripts/recording.ts RECORDING.json live|accelerated|fixture [UTC_FROM UTC_TO]",
    );
  const { data, sha256 } = replayRecording(
    await Bun.file(file).json(),
    clock,
    from !== undefined && to !== undefined ? { from, to } : undefined,
  );
  const { version, runId } = data.catalog;
  console.log(JSON.stringify({ version, clock, runId, sha256 }));
}
