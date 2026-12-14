import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingSchema } from "./evidence.ts";
import { trials } from "./trials.ts";

test("an offline MQTT gap hides both devices without stopping production or exposing the answer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-trial-"));
  try {
    const out = join(dir, "run");
    const args = ["--out", out, "--case", "02", "--seed", "20261015"];
    expect(await trials(args)).toBe(true);
    await expect(trials(args)).rejects.toThrow("EEXIST");
    const files = await readdir(join(out, "operator"));
    expect(files).toHaveLength(1);
    const path = join(out, "operator", files[0] ?? "");
    expect((await stat(path)).mode & 0o222).toBe(0);
    const text = await Bun.file(path).text();
    expect(text).not.toMatch(
      /fault|stop_reason|seed|scenario|trueDimension|command|maintenance|intervention/i,
    );
    const bundle = JSON.parse(text);
    const { observations, catalog } = recordingSchema.parse(bundle.recording);
    const since = (time: string) => (Date.parse(time) - Date.parse(catalog.startedAt)) / 1000;
    const gap = observations.filter((o) => since(o.observedAt) > 250 && since(o.observedAt) <= 430);
    for (const asset of ["pump-coolant", "conveyor-inspect"]) {
      expect(gap.some((o) => o.asset === asset)).toBe(false);
      expect(observations.some((o) => o.asset === asset && since(o.observedAt) <= 250)).toBe(true);
      expect(observations.some((o) => o.asset === asset && since(o.observedAt) > 430)).toBe(true);
    }
    for (const asset of ["press-op40", "compressor-001", "robot-pack"])
      expect(gap.some((o) => o.asset === asset && o.quality === "good")).toBe(true);
    const counts = gap.filter((o) => o.asset === "robot-pack" && o.signal === "good_count");
    expect(Number(counts.at(-1)?.value)).toBeGreaterThan(Number(counts[0]?.value));
    expect(observations.every((o) => o.observedAt < bundle.to && o.provenance === "miravo")).toBe(
      true,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

test("pressure alone does not reveal downstream loss, cause or future recovery", async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-pressure-"));
  try {
    const out = join(dir, "run");
    expect(
      await trials(["--out", out, "--seed", "20261017", "--case", "ambiguous", "--shuffle"]),
    ).toBe(true);
    const manifest = await Bun.file(join(out, "private", "manifest.json")).json();
    const [entry] = manifest.results;
    const text = await Bun.file(join(out, "operator", entry.file)).text();
    expect(new Bun.CryptoHasher("sha256").update(text).digest("hex")).toBe(entry.sha256);
    expect(text).not.toMatch(/leak|ambiguous|press-op40|robot-pack|recovered/i);
    const { catalog, observations } = recordingSchema.parse(JSON.parse(text).recording);
    expect(catalog.signals.map((s) => s.signal)).toEqual(["header_pressure"]);
    expect(observations.some((o) => typeof o.value === "number" && o.value < 6.5)).toBe(true);
    expect(entry.checks.stoppedAt).toBeGreaterThan(entry.checks.lowAt);
    expect(entry.checks.resumedAt).toBeGreaterThan(entry.checks.restoredAt);
    expect(Date.parse(entry.to) - Date.parse(catalog.startedAt)).toBeLessThan(
      entry.checks.restoredAt * 1000,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
