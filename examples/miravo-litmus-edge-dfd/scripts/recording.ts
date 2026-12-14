import { z } from "zod";
import { type Observation, type Recording, recordingSchema, type Signal } from "./evidence.ts";

interface Health {
  startedMs: number;
  heartbeatMs: number;
  lastHeartbeatMs: number | null;
  read: { observedMs: number; good: boolean } | null;
}

type Observer = Health &
  (
    | { protocol: "mqtt"; route: string; heartbeatRoute: string | null }
    | { protocol?: Exclude<Signal["protocol"], "mqtt"> }
  );

/** Use one observer clock. For MQTT, supply the subscribed route and the topic of the health evidence. */
export function observationQuality(health: Observer, nowMs: number): Observation["quality"] {
  const { startedMs, heartbeatMs, lastHeartbeatMs, read } = health;
  const times = [startedMs, nowMs];
  if (read) times.push(read.observedMs);
  if (lastHeartbeatMs !== null) times.push(lastHeartbeatMs);
  if (
    !Number.isSafeInteger(heartbeatMs) ||
    heartbeatMs <= 0 ||
    times.some((time) => !Number.isFinite(time) || time > nowMs)
  ) {
    throw new Error(
      "Use a positive heartbeat interval and observation times through the current instant.",
    );
  }
  const timeout = heartbeatMs * 3;
  if (!read) return nowMs - startedMs >= timeout ? "missing" : "warming";
  if (!read.good) return "bad";
  const sameSubscription =
    health.protocol !== "mqtt" || (health.route && health.route === health.heartbeatRoute);
  const latest =
    lastHeartbeatMs !== null && sameSubscription
      ? Math.max(read.observedMs, lastHeartbeatMs)
      : read.observedMs;
  return nowMs - latest >= timeout ? "stale" : "good";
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
