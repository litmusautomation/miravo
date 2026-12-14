import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingSchema } from "./evidence.ts";
import { type Case, trials } from "./trials.ts";
import { bearingEnd, compareBearing } from "./trials-bearing.ts";
import { check } from "./trials-checks.ts";
import { MissingMeasurement, type Run, run } from "./trials-run.ts";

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
    const { subject, baseline, stagger }: { subject: Run; baseline: Run; stagger?: Run } =
      await Bun.file(join(out, "private", `${id}.json`)).json();
    const {
      results: [entry],
    } = await Bun.file(join(out, "private", "manifest.json")).json();
    const { recording } = await Bun.file(join(out, "operator", entry.file)).json();
    return {
      verified,
      subject,
      baseline,
      stagger,
      checks: entry.checks,
      recording: recordingSchema.parse(recording),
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

test("an uncontrolled bearing recurrence invalidates the first continuous pair after sensor gaps", async () => {
  const baseline = await run(20261010, "control", bearingEnd);
  const subject = await run(20261010, "bearing", bearingEnd);
  const checks = compareBearing(subject, baseline);
  const { recheck } = checks;
  if (!checks.after || !recheck || !("from" in recheck))
    throw new Error("Expected a complete bearing recheck.");
  expect(checks.verified).toBe(false);
  expect(checks.warningAt).toBeNull();
  for (const second of [2081, 2082, 2083]) {
    expect(subject.samples[second - 1]?.readings.temperature).toBeNull();
    expect(checks.unavailable).toContain(`bearing: bad temperature at second ${second}`);
  }
  expect(checks.after.n).toBe(218);
  expect(checks.after.temperature).toBeCloseTo(69.605459, 5);
  expect(checks.initial.status).toBe("inconclusive");
  expect(checks.initial.wearIn).toEqual(["bearing"]);
  expect(checks.unavailable).toContain("control: bad temperature at second 1675");
  expect(recheck.from).toBeGreaterThan(2200);
  expect(recheck.through - recheck.from).toBe(599);
  expect(recheck.through).toBeLessThanOrEqual(3400);
  expect(recheck.gaps).toBe(0);
  expect(
    baseline.events.some(
      (event) =>
        event.fault === "bearing_wear" &&
        event.type === "fault:triggered" &&
        event.second >= recheck.from &&
        event.second <= recheck.through,
    ),
  ).toBe(true);
  expect(recheck.wearIn).toEqual(["control"]);
  expect(recheck.status).toBe("inconclusive");
  expect(checks.unavailable).toContain("bearing: bad temperature at second 2234");
  for (const [run, summary] of [
    [subject, recheck.after],
    [baseline, recheck.healthy],
  ] as const) {
    if (!summary) throw new Error("Expected matched load readings in the recheck.");
    const rows = run.samples.slice(recheck.from - 1, recheck.through);
    expect(rows).toHaveLength(600);
    expect(
      rows.every(({ readings: x }) => [x.load, x.vibration, x.temperature].every(Number.isFinite)),
    ).toBe(true);
    const eligible = rows.filter(({ readings: x }) => Number(x.load) >= 60 && Number(x.load) < 70);
    expect(summary.n).toBe(eligible.length);
    expect(summary.temperature).toBeCloseTo(
      eligible.reduce((sum, s) => sum + Number(s.readings.temperature), 0) / eligible.length,
      8,
    );
  }
  baseline.samples.length = recheck.through - 1;
  expect(compareBearing(subject, baseline)).toMatchObject({
    verified: false,
    recheck: { status: "inconclusive", through: 3400, continuous: 0 },
  });
}, 15000);

test("missing discharge leaves the comparison unverified and preserves both recordings", async () => {
  const {
    verified,
    subject,
    checks,
    recording: { observations },
  } = await rehearse("08", "20261010");
  expect(verified).toBe(false);
  expect(checks.verified).toBe(false);
  expect(checks.unavailable).toContain("peak: bad airFlow at second 296");
  expect(subject.samples[295]?.readings.airFlow).toBeNull();
  expect(observations).toContainEqual(
    expect.objectContaining({ signal: "discharge_flow", quality: "bad", value: null }),
  );
}, 15000);

test("stagger coolant beyond recharge during the same planned machining check and restart", async () => {
  const { verified, subject, baseline, stagger, checks, recording } = await rehearse(
    "08",
    "20261008",
  );
  if (!stagger) throw new Error("Missing staggered run");
  expect(checks.peak.peakKw).toBeGreaterThan(checks.base.peakKw + 10);
  expect(checks.delayed.peakKw).toBeLessThan(checks.peak.peakKw);
  expect(verified).toBe(true);
  expect(stagger.seed).toBe(subject.seed);
  expect(baseline.seed).toBe(subject.seed);
  for (const r of [subject, stagger]) {
    const recharge = r.steps.filter((s) => s.action.includes("load_pressure"));
    expect(recharge.map((s) => s.second)).toEqual([265, 287]);
    const pulse = r.samples.filter((s) => s.readings.frequency === 50);
    expect(
      Math.max(...r.samples.slice(265).map((s) => Number(s.readings.drivePower))),
    ).toBeLessThanOrEqual(3);
    expect(pulse).toHaveLength(22);
    expect(pulse.filter((s) => Number(s.readings.airFlow) > 0)).toHaveLength(
      r === subject ? 22 : 0,
    );
    if (r === stagger) expect(pulse[0]?.second).toBeGreaterThan(checks.delayed.unloaded);
  }
  const samples = stagger.samples.slice(265, checks.endSecond);
  expect(samples.length).toBeGreaterThanOrEqual(225);
  for (const [r, summary] of [
    [subject, checks.peak],
    [baseline, checks.base],
    [stagger, checks.delayed],
  ] as const) {
    const window = r.samples.slice(265, checks.endSecond);
    expect(summary.peakKw).toBe(Math.max(...window.map((s) => Number(s.readings.grid))));
    const hold = window.find((s) => s.readings.state === "down_planned");
    if (!hold) throw new Error("Missing planned machining check");
    expect(hold.readings.cut).toBe(Number(r.samples[264]?.readings.cut) + 1);
    expect(hold.second).toBeGreaterThan(checks.peak.peakAt);
    expect(hold.second).toBe(checks.holdAt);
    expect(
      r.samples
        .slice(hold.second - 1, hold.second - 1 + 300)
        .every((s) => s.readings.state === "down_planned" && s.readings.cut === hold.readings.cut),
    ).toBe(true);
    expect(r.samples.at(-1)?.readings.cut).toBeGreaterThan(Number(hold.readings.cut));
    expect(summary.packed).toBeGreaterThan(0);
    const packs = r.completions.filter((e) => {
      const at = e.history.at(-1)?.handedOff;
      return (
        e.station === "robot-pack" &&
        e.disposition === "good" &&
        typeof at === "number" &&
        at > 265 &&
        at <= checks.endSecond
      );
    });
    expect(summary.packed).toBe(packs.length);
    if (r !== subject) expect(summary.packed).toBe(checks.peak.packed);
    expect(
      r.samples.slice(checks.endSecond - 2, checks.endSecond).map((s) => s.readings.airFlow),
    ).toEqual([0, 0]);
  }
  expect(checks.delayed.kwh).toBeCloseTo(
    samples.reduce((sum, s) => sum + Number(s.readings.grid), 0) / 3600,
    9,
  );
  expect(checks.delayed.rechargeFt3).toBeGreaterThan(0);
  expect(checks.delayed.deliveredFt3).toBeGreaterThanOrEqual(0.99 * checks.peak.deliveredFt3);
  expect(checks.delayed.finalBar).toBeGreaterThanOrEqual(checks.peak.finalBar - 0.05);
  expect(checks.delayed.coolantM3).toBeGreaterThanOrEqual(0.99 * checks.peak.coolantM3);
  expect(checks.workMatched).toBe(true);
  expect(checks.peak.rechargeAmps).toBeGreaterThan(checks.base.rechargeAmps);
  expect(checks.peak.rechargeDriveKw).toBeGreaterThan(checks.base.rechargeDriveKw);
  expect(checks.simultaneous).toBe(true);
  expect(checks.boostGridDeltaKw).toBeGreaterThan(10);
  const release = checks.holdAt + 300 - 1;
  const partial = baseline.completions.filter((e) => Number(e.history[0]?.started) < release);
  expect(
    partial.some(
      (e) => e.station === "robot-pack" && Number(e.history.at(-1)?.handedOff) > release,
    ),
  ).toBe(true);
  expect(
    check("08", subject, { ...baseline, completions: partial }, recording, stagger),
  ).toMatchObject({ verified: false });
  stagger.samples.length = checks.endSecond - 1;
  expect(() => check("08", subject, baseline, recording, stagger)).toThrow(MissingMeasurement);
}, 15000);
