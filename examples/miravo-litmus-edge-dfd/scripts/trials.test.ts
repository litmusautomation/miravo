import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingSchema } from "./evidence.ts";
import { trials } from "./trials.ts";
import type { Case, Run } from "./trials-run.ts";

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
    expect(
      observations.some(
        (o) => o.signal === "good_count" && o.sourceAt !== null && o.sourceAt < o.observedAt,
      ),
    ).toBe(true);
    expect(observations.find((o) => o.signal === "header_pressure")?.sourceAt).toBe(bundle.from);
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
    const full = join(dir, "full");
    await trials(["--out", full, "--seed", "20261017", "--case", "01"]);
    const [file] = await readdir(join(full, "operator"));
    const other = recordingSchema.parse(
      (await Bun.file(join(full, "operator", file ?? "")).json()).recording,
    );
    const pressure = other.observations.filter((o) => o.signal === "header_pressure");
    expect(pressure.map((o) => o.observedAt)).toEqual(observations.map((o) => o.observedAt));
    expect(pressure.map((o) => o.value)).not.toEqual(observations.map((o) => o.value));
    expect(entry.checks.stoppedAt).toBeGreaterThan(entry.checks.lowAt);
    expect(entry.checks.resumedAt).toBeGreaterThan(entry.checks.restoredAt);
    expect(Date.parse(entry.to) - Date.parse(catalog.startedAt)).toBeLessThan(
      entry.checks.restoredAt * 1000,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

async function rehearse(id: Case, seed: string) {
  const dir = await mkdtemp(join(tmpdir(), "detroit-rehearsal-"));
  try {
    const out = join(dir, "run");
    const verified = await trials(["--out", out, "--seed", seed, "--case", id]);
    const { subject }: { subject: Run } = await Bun.file(join(out, "private", `${id}.json`)).json();
    const {
      results: [entry],
    } = await Bun.file(join(out, "private", "manifest.json")).json();
    const { recording } = await Bun.file(join(out, "operator", entry.file)).json();
    return {
      verified,
      subject,
      checks: entry.checks,
      observations: recordingSchema.parse(recording).observations,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("air loss can stop the robots without a press trip; recovery waits for both and a new pack", async () => {
  const { verified, subject, checks } = await rehearse("01", "20261008");
  expect(verified).toBe(true);
  expect(subject.samples.some((s) => s.pressFault)).toBe(false);
  const grips = subject.events.filter((e) => e.fault === "gripper_misgrip");
  expect(new Set(grips.map((e) => e.assetId))).toEqual(new Set(["robot-transfer", "robot-pack"]));
  expect(checks.stoppedAt).toBeGreaterThan(checks.lowAt);
  expect(checks.stoppedAt).toBe(grips[0]?.second);
  expect(checks.clearedAt).toBe(grips.at(-1)?.second);
  const pack = subject.completions.find(
    (e) => e.station === "robot-pack" && e.serialSeq === checks.recoveredSerial,
  );
  expect(pack?.disposition).toBe("good");
  expect(pack?.history.find((s) => s.station === "robot-transfer")?.handedOff).toBeGreaterThan(
    Math.max(checks.clearedAt, checks.restoredAt),
  );
  expect(checks.resumedAt).toBe(pack?.history.at(-1)?.handedOff);
}, 15000);

test("a bearing sensor gap keeps the measured comparison but cannot certify recovery", async () => {
  const { verified, subject, checks } = await rehearse("03", "20261008");
  expect(verified).toBe(false);
  expect(checks.verified).toBe(false);
  expect(checks.warningAt).toBeNull();
  for (const second of [2081, 2082, 2083]) {
    expect(subject.samples[second - 1]?.readings.temperature).toBeNull();
    expect(checks.unavailable).toContain(`bearing: bad temperature at second ${second}`);
  }
  expect(checks.after.n).toBe(218);
  expect(checks.after.temperature).toBeCloseTo(69.605459, 5);
}, 15000);

test("missing discharge leaves the comparison unverified and preserves both recordings", async () => {
  const { verified, subject, checks, observations } = await rehearse("08", "20261010");
  expect(verified).toBe(false);
  expect(checks.verified).toBe(false);
  expect(checks.unavailable).toContain("peak: bad airFlow at second 296");
  expect(subject.samples[295]?.readings.airFlow).toBeNull();
  expect(observations).toContainEqual(
    expect.objectContaining({ signal: "discharge_flow", quality: "bad", value: null }),
  );
}, 15000);

test("staggering shifts both ends of recharge and accounts for delayed demand", async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-demand-"));
  try {
    const out = join(dir, "run");
    await trials(["--out", out, "--seed", "20261008", "--case", "08"]);
    const { subject, baseline, stagger } = await Bun.file(join(out, "private", "08.json")).json();
    const recharge = (r: Run) =>
      r.steps.filter((s) => s.action.includes("load_pressure")).map((s) => s.second);
    expect(recharge(subject)).toEqual([265, 287]);
    expect(recharge(stagger)).toEqual([280, 302]);
    expect(stagger.seed).toBe(subject.seed);
    expect(baseline.seed).toBe(subject.seed);
    const {
      results: [{ checks }],
    } = await Bun.file(join(out, "private", "manifest.json")).json();
    const delayed: Run = stagger;
    const samples = delayed.samples.slice(265, checks.endSecond);
    expect(checks.endSecond).toBeGreaterThan(302);
    expect(checks.delayed.kwh).toBeCloseTo(
      samples.reduce((sum, s) => sum + Number(s.readings.grid), 0) / 3600,
      9,
    );
    expect(checks.delayed.peakKw).toBe(Math.max(...samples.map((s) => Number(s.readings.grid))));
    expect(checks.delayed.rechargeFt3).toBeGreaterThan(0);
    expect(checks.endSecond).toBeGreaterThanOrEqual(
      Math.max(checks.peak.unloaded, checks.delayed.unloaded),
    );
    expect(checks.peak.packed).toBe(checks.delayed.packed);
    expect(checks.delayed.peakKw).toBeLessThan(checks.peak.peakKw);
    expect(checks.delayed.deliveredFt3).toBeLessThan(0.99 * checks.peak.deliveredFt3);
    expect(checks.delayed.finalBar).toBeLessThan(checks.peak.finalBar - 0.05);
    expect(checks.workMatched).toBe(false);
    expect(checks.verified).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
