import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingSchema } from "./evidence.ts";
import { type Case, type TrialEvidence, trials } from "./trials.ts";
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
    const raw = await Bun.file(join(out, "operator", entry.file)).text();
    const { recording, parts }: TrialEvidence = JSON.parse(raw);
    const summary = await Bun.file(join(out, "readable", entry.summary)).text();
    return {
      raw,
      summary,
      parts,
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

test.each(["01", "normal", "ambiguous"] as const)(
  "%s needs continuous pressure and pack evidence in both arms",
  async (id) => {
    const { subject, baseline, recording, verified } = await rehearse(id, "20261008");
    expect(verified).toBe(true);
    const row = subject.samples[299];
    if (!row) throw new Error("Missing pressure sample.");
    row.readings.pressure = null;
    expect(() => check(id, subject, baseline, recording)).toThrow("missing pressure at second 300");
    row.readings.pressure = 7;
    baseline.samples[399]?.bad.push("packed");
    expect(() => check(id, subject, baseline, recording)).toThrow("bad packed at second 400");
  },
  15000,
);

test.each([
  ["05", 380],
  ["10", 884],
] as const)(
  "%s isolates incidental failures in both cooling arms but never certifies a flow gap",
  async (id, second) => {
    const { subject, baseline, recording, checks, verified } = await rehearse(id, "20261008");
    const original = await run(subject.seed, subject.mode, 2200);
    const control = await run(subject.seed, "control", 2200);
    expect(control.samples.slice(second - 1, second + 4).map((s) => s.readings.flow)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(() => check(id, original, control, recording)).toThrow(
      `control: bad flow at second ${second}`,
    );
    expect(verified).toBe(true);
    expect(checks.lost).toBeLessThan(checks.warm);
    expect(checks.warm).toBeLessThan(checks.restored);
    expect(checks.restored).toBeLessThan(checks.stable);
    expect(checks.stable).toBeLessThan(checks.output);
    expect(checks.cleared).toBe(id === "05" ? 1150 : 1451);
    expect(subject.digest).not.toBe(original.digest);
    expect(baseline.digest).toBe(subject.digest);
    for (const arm of [subject, baseline]) {
      expect(arm.samples).toHaveLength(2200);
      expect(
        arm.samples.every((s) =>
          [s.readings.flow, s.readings.sump, s.readings.packed].every(Number.isFinite),
        ),
      ).toBe(true);
    }
    baseline.samples[2199]?.bad.push("flow");
    expect(() => check(id, subject, baseline, recording)).toThrow(
      "control: bad flow at second 2200",
    );
    const row = subject.samples[299];
    if (!row) throw new Error("Missing cooling sample.");
    row.readings.sump = Infinity;
    expect(() => check(id, subject, baseline, recording)).toThrow("missing sump at second 300");
  },
  15000,
);

test("generator pickup requires numeric production and unmet load observations", async () => {
  const { subject, baseline, recording, checks, verified } = await rehearse("09", "20261008");
  expect(verified).toBe(true);
  expect(checks.utilities).toBe(264);
  const row = subject.samples[263];
  if (!row) throw new Error("Missing generator pickup.");
  row.readings.production = null;
  row.readings.unserved = 0.005;
  expect(() => check("09", subject, baseline, recording)).toThrow(
    "missing production at second 264",
  );
  row.readings.unserved = null;
  expect(() => check("09", subject, baseline, recording)).toThrow(MissingMeasurement);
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

test("private serial evidence replays setup and escape checks without disclosing dimensions", async () => {
  const { subject, baseline, recording, raw, summary, verified } = await rehearse("07", "20261008");
  expect(verified).toBe(true);
  expect(check("06", subject, baseline, recording)).toMatchObject({ verified: true });
  expect(check("07", subject, baseline, recording)).toMatchObject({ verified: true });
  for (const text of [raw, summary]) expect(text).not.toContain("trueDimension");
}, 60000);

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
  const { verified, subject, baseline, stagger, checks, recording, raw, parts, summary } =
    await rehearse("08", "20261008");
  if (!stagger) throw new Error("Missing staggered run");
  expect(checks.peak.peakKw).toBeGreaterThan(checks.base.peakKw + 10);
  expect(checks.delayed.peakKw).toBeLessThan(checks.peak.peakKw);
  const initial = subject.samples[264]?.readings.frequency;
  if (typeof initial !== "number") throw new Error("Missing pre-boost frequency.");
  expect(initial).toBeCloseTo(45.42366, 5);
  for (const [arm, start] of [
    [subject, 265],
    [baseline, Infinity],
    [stagger, 310],
  ] as const) {
    for (const row of arm.samples.slice(265, checks.endSecond)) {
      const expected = row.second > start && row.second <= start + 22 ? 50 : initial;
      expect(row.readings.frequency).toBe(expected);
      expect(row.setpointHz).toBe(expected);
    }
  }
  expect(checks.peak.driveKwSeconds).toBeCloseTo(441.492, 3);
  expect(checks.peak.driveKwSeconds).toBeGreaterThan(checks.base.driveKwSeconds);
  expect(checks.failedCriteria).toEqual([]);
  expect(verified).toBe(true);
  const drift = structuredClone(baseline);
  const last = drift.samples[checks.endSecond - 1];
  if (!last) throw new Error("Missing last baseline sample.");
  last.setpointHz = 46;
  expect(check("08", subject, drift, recording, stagger)).toMatchObject({
    verified: false,
    failedCriteria: ["setpointParity"],
  });
  last.setpointHz = initial;
  for (const row of drift.samples.slice(565, checks.endSecond)) row.readings.drivePower = 2;
  expect(check("08", subject, drift, recording, stagger)).toMatchObject({
    verified: false,
    failedCriteria: ["driveEnergyAboveBaseline"],
  });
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
  expect(checks.endSecond).toBe(checks.holdAt + 299);
  expect(checks.settledAt).toBeGreaterThanOrEqual(490);
  expect(checks.settledAt).toBeLessThanOrEqual(checks.endSecond);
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
    const fresh = r.completions.find(
      (e) =>
        e.station === "robot-pack" &&
        e.disposition === "good" &&
        Number(e.history[0]?.started) >= checks.endSecond,
    );
    expect(checks.restarts).toContainEqual({
      mode: r.mode,
      release: checks.endSecond,
      serial: fresh?.serialSeq,
      started: fresh?.history[0]?.started,
      packedAt: fresh?.history.at(-1)?.handedOff,
    });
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
      r.samples.slice(checks.settledAt - 2, checks.settledAt).map((s) => s.readings.airFlow),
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
  const seconds = (at: string) => (Date.parse(at) - Date.parse(recording.catalog.startedAt)) / 1000;
  const cut = parts.find((p) => p.station === "cnc-op10" && seconds(p.started) >= release);
  const pack = parts.find((p) => p.station === "robot-pack" && p.serial === cut?.serial);
  if (!cut || !pack) throw new Error("Missing roughing or packing receipt after restart.");
  expect(pack.disposition).toBe("good");
  expect(seconds(pack.at)).toBeGreaterThan(seconds(cut.at));
  expect(seconds(recording.observations.at(-1)?.observedAt ?? "")).toBeGreaterThanOrEqual(
    seconds(pack.at),
  );
  expect(summary).toContain(pack.serial);
  for (const text of [raw, summary]) {
    expect(text).not.toContain(baseline.runId);
    expect(text).not.toContain(stagger.runId);
    expect(text).not.toMatch(
      /trueDimension|baseline|stagger|recharge|scenario|command|intervention|seed|setpoint/i,
    );
  }
  const partial = baseline.completions.filter((e) => Number(e.history[0]?.started) < release);
  expect(
    partial.some(
      (e) => e.station === "robot-pack" && Number(e.history.at(-1)?.handedOff) > release,
    ),
  ).toBe(true);
  expect(
    check("08", subject, { ...baseline, completions: partial }, recording, stagger),
  ).toMatchObject({
    verified: false,
    failedCriteria: expect.arrayContaining(["holdAndRestart"]),
    restarts: [expect.anything(), null, expect.anything()],
  });
  for (const [key, from] of [
    ["airFlow", 265],
    ["airFlow", 287],
    ["flow", 265],
  ] as const) {
    for (const factor of [0.9, 1.1]) {
      const changed = structuredClone(stagger);
      for (const sample of changed.samples.slice(from, release))
        sample.readings[key] = Number(sample.readings[key]) * factor;
      expect(check("08", subject, baseline, recording, changed)).toMatchObject({
        verified: false,
        workMatched: false,
      });
    }
  }
  const tail = stagger.samples[release - 1];
  if (!tail) throw new Error("Missing last inspection sample.");
  tail.readings.grid = 99;
  expect(check("08", subject, baseline, recording, stagger)).toMatchObject({
    verified: false,
    failedCriteria: expect.arrayContaining(["lowerStaggeredPeak"]),
    delayed: { peakKw: 99 },
  });
  tail.readings.grid = null;
  expect(() => check("08", subject, baseline, recording, stagger)).toThrow(
    `missing grid at second ${release}`,
  );
  stagger.samples.length = checks.endSecond - 1;
  expect(() => check("08", subject, baseline, recording, stagger)).toThrow(MissingMeasurement);
}, 15000);
