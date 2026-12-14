import { expect, test } from "bun:test";
import { audit, trace } from "../../../examples/miravo-litmus-edge-dfd/scripts/trace.ts";

type Trace = Awaited<ReturnType<typeof trace>>;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function quality(run: Trace, first: number, last: number) {
  const readings = run.observations.completions
    .filter((e) => e.station === "conveyor-inspect" && e.serialSeq >= first && e.serialSeq <= last)
    .map((e) => {
      const inspection = e.history.at(-1)?.inspection;
      const final = inspection?.readings.at(-1);
      const actual = run.privateRecord.dimensions[e.serialId];
      const wear = e.history[0]?.machining?.wearPct;
      if (!inspection || !final || actual === undefined || wear === undefined)
        throw new Error(`Missing process record for ${e.serialId}.`);
      const nominal = e.serialSeq <= 400 ? 40 : 42;
      expect(inspection.lower).toBeCloseTo(nominal - 0.02, 6);
      expect(inspection.upper).toBeCloseTo(nominal + 0.02, 6);
      const rejected = Math.abs(final.measured - nominal) > 0.02;
      expect(final.decision).toBe(rejected ? "reject" : "accept");
      expect(e.disposition).toBe(rejected ? "scrap" : "good");
      return { wear, actual: actual - nominal, measured: final.measured - nominal, rejected };
    });
  expect(readings.length).toBeGreaterThan((last - first + 1) * 0.9);
  return {
    wear: mean(readings.map((r) => r.wear)),
    actual: mean(readings.map((r) => r.actual)),
    measured: mean(readings.map((r) => r.measured)),
    rejects: readings.filter((r) => r.rejected).length / readings.length,
  };
}

function cutting(run: Trace, start: number, end: number) {
  const rows = run.observations.samples
    .slice(start, end)
    .filter((s) => s.load >= 60 && s.load < 70);
  expect(rows.length).toBeGreaterThan(5);
  return {
    load: mean(rows.map((s) => s.load)),
    temperature: mean(rows.map((s) => s.temperature)),
    vibration: mean(rows.map((s) => s.vibration)),
  };
}

test("03: vibration leads bearing heating at matched cutting load and service restores both", async () => {
  const control = await trace("healthy");
  const incident = await trace("bearing");
  expect(incident.observations.samples.slice(0, 250)).toEqual(
    control.observations.samples.slice(0, 250),
  );
  const onset = cutting(incident, 250, 270);
  const peak = cutting(incident, 290, 325);
  const normal = cutting(control, 290, 325);
  expect(Math.abs(peak.load - normal.load)).toBeLessThan(2);
  expect(peak.vibration).toBeGreaterThan(2 * onset.vibration);
  expect(peak.vibration).toBeGreaterThan(2 * normal.vibration);
  expect(peak.temperature - normal.temperature).toBeGreaterThan(4);
  expect(peak.temperature - normal.temperature).toBeLessThan(10);
  expect(
    cutting(incident, 340, 380).temperature - cutting(control, 340, 380).temperature,
  ).toBeGreaterThan(12);
  expect(control.privateRecord.warningAt).toBeUndefined();
  expect(incident.privateRecord.warningAt).toBeGreaterThan(250);
  expect(incident.privateRecord.warningAt).toBeLessThan(380);
  const { samples, completions } = incident.observations;
  const interrupted = samples[379];
  const hold = samples.slice(380, 680);
  const stopped = hold.find((s) => s.running === false);
  if (!interrupted || !stopped)
    throw new Error("Observe OP10 cutting and coasting to rest before service.");
  expect(interrupted.running).toBe(true);
  expect(interrupted.progress).toBeGreaterThan(0);
  expect(hold).toHaveLength(300);
  expect(
    hold.every(
      (s) =>
        s.stopReason === "manual_stop" &&
        s.serial === interrupted.serial &&
        s.progress === interrupted.progress &&
        s.completed === interrupted.completed,
    ),
  ).toBe(true);
  const idle = hold.filter((s) => s.second >= stopped.second);
  expect(idle.length).toBeGreaterThan(280);
  expect(
    idle.every(
      (s) => s.running === false && s.load === 0 && s.power === 0 && s.hours === stopped.hours,
    ),
  ).toBe(true);
  expect(control.observations.samples[679]?.completed).toBeGreaterThan(interrupted.completed);
  expect(incident.privateRecord.maintenance[0]).toMatchObject({
    assetId: "cnc-op10",
    reason: "manual",
    second: 680,
  });
  expect(incident.privateRecord.faults.filter((f) => f.fault === "bearing_wear")).toMatchObject([
    { active: true, second: 250 },
    { active: false, second: 680 },
  ]);
  const resumed = completions.find(
    (e) => e.station === "cnc-op10" && e.serialSeq === interrupted.serial,
  );
  expect(resumed?.history[0]?.started).toBeLessThan(380);
  expect(resumed?.history[0]?.finished).toBeGreaterThan(680);
  expect(samples.at(-1)?.hours).toBeGreaterThan(stopped.hours);
  expect(samples.at(-1)?.completed).toBeGreaterThan(interrupted.completed);
  const after = cutting(incident, 1600, 2200);
  const healthy = cutting(control, 1600, 2200);
  expect(Math.abs(after.load - healthy.load)).toBeLessThan(2);
  expect(Math.abs(after.temperature - healthy.temperature)).toBeLessThan(2);
  expect(Math.abs(after.vibration - healthy.vibration)).toBeLessThan(2);
}, 15000);

async function compareInserts() {
  const run = await trace("scheduled");
  const early = await trace("early-insert");
  return { run, early };
}
let pair: ReturnType<typeof compareInserts> | undefined;
const inserts = () => (pair ??= compareInserts());

test("04: an earlier insert change during break prevents the late DET-A drift and inspection losses", async () => {
  const { run, early } = await inserts();
  const fresh = quality(run, 1, 80);
  const worn = quality(run, 321, 400);
  const replaced = quality(early, 321, 400);
  const next = quality(run, 401, 440);
  expect(early.privateRecord.digest).toBe(run.privateRecord.digest);
  expect(early.privateRecord.seed).toBe(run.privateRecord.seed);
  expect(quality(early, 1, 80)).toEqual(fresh);
  expect(early.privateRecord.inserts[0]).toEqual({ second: 14500, reason: "break" });
  const reset = run.observations.setup[0];
  if (!reset) throw new Error("Observe the insert reset when changeover begins.");
  expect(reset.wear).toBe(0);
  expect(run.privateRecord.inserts[0]).toEqual({
    second: reset.second,
    reason: "changeover",
  });
  expect(worn.wear).toBeGreaterThan(10);
  expect(worn.measured).toBeLessThan(0.02);
  for (const clean of [fresh, replaced, next]) {
    expect(clean.wear).toBeLessThan(5);
    expect(clean.measured).toBeLessThan(worn.measured - 0.006);
    expect(clean.actual).toBeLessThan(worn.actual - 0.006);
    expect(clean.rejects).toBeLessThan(worn.rejects);
  }
}, 120000);

test("06: the last A drains through planned setup before the first conforming B", async () => {
  const { run, early } = await inserts();
  for (const {
    observations: { completions, setup },
    privateRecord,
  } of [run, early]) {
    const packed = completions.filter(
      (e) => e.station === "robot-pack" && e.disposition === "good",
    );
    const lastA = packed.find((e) => e.serialSeq === 400);
    const firstB = packed.find((e) => e.serialSeq > 400);
    const boundary = lastA?.history[0]?.finished;
    const drained = lastA?.history.at(-1)?.handedOff;
    const cut = firstB?.history[0];
    if (!boundary || !drained || !cut || !firstB)
      throw new Error("Trace both orders through packing.");
    expect(lastA).toMatchObject({ productCode: "DET-A", lotId: "DETA-000001" });
    expect(firstB).toMatchObject({ serialSeq: 401, productCode: "DET-B", lotId: "DETB-000002" });
    const change = Math.ceil(boundary);
    expect(setup[0]?.second).toBe(change);
    expect(setup[0]?.wear).toBe(0);
    expect(lastA?.history[0]?.machining?.wearPct).toBeGreaterThan(1);
    expect(privateRecord.inserts.at(-1)).toEqual({ second: change, reason: "changeover" });
    expect(setup.every((s) => s.state === "down_planned")).toBe(true);
    expect(cut.started - boundary).toBeCloseTo(900, 5);
    expect(drained).toBeGreaterThan(boundary);
    expect(drained).toBeLessThan(cut.started);
    expect(cut.machining?.wearPct).toBeLessThan(0.1);
    expect(firstB.history.find((s) => s.inspection)?.inspection).toMatchObject({
      lower: 41.98,
      upper: 42.02,
    });
    expect(privateRecord.dimensions[firstB.serialId]).toBeGreaterThanOrEqual(41.98);
    expect(privateRecord.dimensions[firstB.serialId]).toBeLessThanOrEqual(42.02);
  }
}, 120000);

test("07: a later private audit contains a packed miss and same-lot siblings without rewriting the recheck", async () => {
  const { run, early } = await inserts();
  const { completions, runId } = run.observations;
  const before = JSON.stringify(run.observations);
  expect(before).not.toContain("trueDimensionMm");
  const result = audit(run, run.privateRecord.seconds);
  expect(result.escapes).toEqual([`${runId}:393`]);
  const history = completions.filter((e) => e.serialId === result.escapes[0]);
  expect(history.map((e) => e.station)).toEqual([
    "cnc-op10",
    "cnc-op20",
    "robot-transfer",
    "press-op40",
    "conveyor-inspect",
    "robot-pack",
  ]);
  expect(
    history.every(
      (e) => e.disposition === "good" && e.lotId === "DETA-000001" && e.productCode === "DET-A",
    ),
  ).toBe(true);
  const pack = history.at(-1);
  const inspection = pack?.history.find((s) => s.inspection)?.inspection;
  const packedAt = pack?.history.at(-1)?.handedOff;
  if (!pack || !inspection || !packedAt)
    throw new Error("Trace the miss through inspection and packing.");
  expect(pack.history[0]?.machining?.wearPct).toBeGreaterThan(10);
  expect(inspection.readings.map((r) => r.decision)).toEqual(["recheck", "accept"]);
  expect(inspection.readings.at(-1)?.measured).toBeLessThanOrEqual(inspection.upper);
  expect(run.privateRecord.dimensions[pack.serialId]).toBeGreaterThan(inspection.upper);
  expect(audit(run, packedAt - 1).holds).toEqual([]);
  const rejected = completions.filter((e) => e.serialSeq <= 400 && e.disposition === "scrap");
  const held = new Set(result.holds);
  expect(held.has(pack.serialId)).toBe(true);
  expect(held.size).toBeGreaterThan(1);
  expect(held.size + rejected.length).toBe(400);
  for (const e of completions)
    if (e.station === "robot-pack" || e.disposition === "scrap")
      expect(held.has(e.serialId)).toBe(e.serialSeq <= 400 && e.disposition === "good");
  expect(JSON.stringify(run.observations)).toBe(before);
  expect(audit(early, early.privateRecord.seconds).holds).toEqual([]);
  expect(() => audit({ ...run, privateRecord: early.privateRecord }, 24000)).toThrow("same run");
}, 120000);
