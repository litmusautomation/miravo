import { beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "./campaign.ts";
import { trials } from "./trials.ts";
import { compareBearing } from "./trials-bearing.ts";
import type { Run } from "./trials-run.ts";

let subject: Run, baseline: Run, passed: boolean, checks: ReturnType<typeof compareBearing>;

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-bearing-"));
  try {
    const out = join(dir, "run");
    passed = await trials(["--out", out, "--case", "03", "--seed", "20261008"]);
    ({ subject, baseline } = await Bun.file(join(out, "private", "03.json")).json());
    const manifest = await Bun.file(join(out, "private", "manifest.json")).json();
    checks = manifest.results[0].checks;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

test("case 03 warns only on injected wear, then recovers on the first complete pair after gaps", () => {
  const wear = (run: Run) =>
    run.events.filter((e) => e.assetId === "cnc-op10" && e.fault === "bearing_wear");
  expect([subject.spindleStage, baseline.spindleStage]).toEqual(["degraded", "degraded"]);
  expect(wear(baseline)).toEqual([]);
  expect(wear(subject)).toMatchObject([
    { second: 250, type: "fault:triggered" },
    { second: 851, type: "fault:cleared" },
  ]);
  expect(passed).toBe(true);
  expect(checks.warningAt).toBe(300);
  const warning = subject.samples[299];
  expect(warning?.readings.load).toBeGreaterThanOrEqual(60);
  expect(warning?.readings.load).toBeLessThan(70);
  expect(warning?.readings.vibration).toBeGreaterThan(9);
  expect(checks.controlWarningAt).toBeNull();
  expect(checks.initial).toMatchObject({ status: "inconclusive", gaps: 3 });
  for (const second of [1601, 1947, 2051]) {
    expect(subject.samples[second - 1]?.readings.temperature).toBeNull();
    expect(checks.unavailable).toContain(`bearing: bad temperature at second ${second}`);
  }
  expect(checks.recheck).toMatchObject({
    from: 2201,
    through: 2800,
    gaps: 0,
    status: "recovered",
    after: { n: 140 },
    healthy: { n: 184 },
    matched: { n: 115 },
  });
  const recheck = checks.recheck;
  if (!recheck || !("matched" in recheck)) throw new Error("Missing recovery comparison.");
  expect(recheck.matched?.delta.load).toBeCloseTo(0.021159, 5);
  expect(recheck.matched?.delta.temperature).toBeCloseTo(1.01562, 5);
  expect(recheck.matched?.delta.vibration).toBeCloseTo(0.508153, 5);
});

test.each([-1, NaN, Infinity])(
  "reject invalid spindle age %f before starting",
  async (spindleHours) => {
    await expect(boot(1, { spindleHours })).rejects.toThrow("spindleHours");
  },
);

test("a lifecycle stage change in either arm invalidates the matched comparison", () => {
  const aged = { spindleEndStage: "advanced_wear" };
  for (const result of [
    compareBearing({ ...subject, ...aged }, baseline),
    compareBearing(subject, { ...baseline, ...aged }),
  ]) {
    expect(result).toMatchObject({ verified: false, isolated: false });
  }
});

test("a successful recheck cannot excuse a control warning or an incomplete onset", () => {
  const control = structuredClone(baseline);
  const warning = subject.samples[299];
  if (!warning) throw new Error("Missing warning sample.");
  control.samples[299] = warning;
  expect(compareBearing(subject, control)).toMatchObject({
    verified: false,
    controlWarningAt: 300,
  });
  const incomplete = structuredClone(subject);
  incomplete.samples[299]?.bad.push("vibration");
  expect(compareBearing(incomplete, baseline)).toMatchObject({
    verified: false,
    recheck: { status: "recovered" },
  });
});

test("matching the average alone cannot replace enough shared load or hide a hot bin", () => {
  const worn = structuredClone(subject),
    control = structuredClone(baseline);
  for (let i = 2200; i < 2800; i++) {
    const a = worn.samples[i]?.readings,
      b = control.samples[i]?.readings;
    if (!a || !b) throw new Error("Missing recheck row.");
    a.load = i < 2259 ? 65 : 64;
    b.load = 65;
    a.temperature = i < 2260 ? 72 : 70;
    b.temperature = 70;
    a.vibration = b.vibration = 5;
  }
  expect(compareBearing(worn, control)).toMatchObject({
    verified: false,
    recheck: { status: "inconclusive", matched: { n: 59 } },
  });
  const row = worn.samples[2259];
  if (!row) throw new Error("Missing boundary row.");
  row.readings.load = 65;
  expect(compareBearing(worn, control)).toMatchObject({
    verified: false,
    recheck: { status: "not recovered", matched: { n: 60, delta: { temperature: 2 } } },
  });
});

test("a complete failed first window cannot be replaced by a later passing one", () => {
  const worn = structuredClone(subject);
  for (const row of worn.samples.slice(1600, 2200)) {
    row.bad = row.bad.filter((k) => k !== "temperature");
    row.readings.temperature = 85;
  }
  const result = compareBearing(worn, baseline);
  expect(result).toMatchObject({ verified: false, initial: { gaps: 0, status: "not recovered" } });
  expect(result.recheck).toBeUndefined();
});
