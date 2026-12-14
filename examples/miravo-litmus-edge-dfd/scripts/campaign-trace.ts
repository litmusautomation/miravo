import { join } from "node:path";
import type { Engine } from "../../../packages/core/src/engine.ts";
import { buildCatalog } from "./catalog.ts";
import { type Recording, recordingSchema } from "./evidence.ts";

export const start = "2026-10-05T10:00:00.000Z";
const epoch = Date.parse(start);
const iso = (second: number) => new Date(epoch + second * 1000).toISOString();
const channels = new Set([
  "compressor-001.header_pressure",
  "compressor-001.motor_current",
  "press-op40.state_label",
  "robot-pack.state_label",
  "robot-pack.good_count",
]);
export const intervention = 250;
export const traceSeconds = 720;

export async function makeTrace(runId: string) {
  const catalog = buildCatalog(
    await Bun.file(join(import.meta.dir, "../le-setup/le-template.json")).json(),
    { runId, startedAt: start, clock: "accelerated" },
  );
  catalog.signals = catalog.signals.filter((s) => channels.has(`${s.asset}.${s.signal}`));
  if (catalog.signals.length !== channels.size)
    throw new Error(
      "Restore the pressure, motor current, station state and pack count routes in the Detroit export.",
    );
  const recording: Recording = { catalog, observations: [], transitions: [] };
  return {
    sample(engine: Engine, second: number) {
      const now = iso(second);
      for (const { asset, signal } of catalog.signals) {
        const member = engine.graph.getNode(asset)?.members.get(signal);
        const base = {
          asset,
          signal,
          observedAt: now,
          ingestedAt: now,
          sourceAt: member ? iso(member.timestamp) : null,
          provenance: "miravo" as const,
        };
        if (member?.quality === "good" && member.value !== null)
          recording.observations.push({ ...base, quality: "good", value: member.value });
        else
          recording.observations.push({
            ...base,
            quality: member ? "bad" : "missing",
            value: null,
          });
      }
    },
    finish: () => recordingSchema.parse(recording),
  };
}

export class Recovery {
  lowAt: number | null = null;
  stoppedAt: number | null = null;
  restoredAt: number | null = null;
  resumedAt: number | null = null;
  clearedAt: number | null = null;
  recoveredSerial: number | null = null;
  sample(pressFault: boolean, second: number, pressure: number) {
    if (pressure < 6.5) this.lowAt ??= second;
    if (pressure < 6.5 || (pressFault && this.clearedAt !== null)) {
      this.restoredAt = null;
      this.resumedAt = null;
      this.recoveredSerial = null;
    }
    if (pressFault) {
      this.stoppedAt ??= second;
      this.clearedAt = null;
    } else if (this.stoppedAt) this.clearedAt ??= second;
    if (this.stoppedAt && pressure >= 6.5) this.restoredAt ??= second;
  }
  shipped(serial: number, pressHandoff: number, packedAt: number) {
    if (
      this.resumedAt ||
      !this.restoredAt ||
      !this.clearedAt ||
      pressHandoff <= this.restoredAt ||
      pressHandoff < this.clearedAt
    )
      return;
    this.resumedAt = packedAt;
    this.recoveredSerial = serial;
  }
  verify(leak: boolean) {
    if (
      leak
        ? !(
            this.lowAt &&
            this.lowAt > intervention &&
            this.stoppedAt &&
            this.stoppedAt > this.lowAt &&
            this.restoredAt &&
            this.restoredAt > this.stoppedAt &&
            this.clearedAt &&
            this.resumedAt
          )
        : this.lowAt || this.stoppedAt
    )
      throw new Error(`Check matched air response: ${JSON.stringify(this)}.`);
  }
}
