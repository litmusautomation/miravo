import { gap, type Run, value } from "./trials-run.ts";

const initialEnd = 2200;
const comparisonSeconds = 600;
const minSupport = 60;
export const bearingEnd = initialEnd + 2 * comparisonSeconds;
export const bearingOptions = { isolateFaults: true, spindleHours: 74 } as const;

function probes(r: Run, t: number, unavailable: string[]) {
  const sample = r.samples[t - 1];
  if (sample?.second !== t) {
    unavailable.push(`${r.mode}: missing sample at second ${t}`);
    return false;
  }
  const missing = (["load", "vibration", "temperature"] as const).filter(
    (key) => !Number.isFinite(sample.readings[key]) || sample.bad.includes(key),
  );
  for (const key of missing) unavailable.push(gap(r, t, key));
  return !missing.length;
}

function cutting(r: Run, a: number, b: number, unavailable: string[]) {
  const rows = [];
  for (let t = a + 1; t <= b; t++) {
    if (!probes(r, t, unavailable)) continue;
    const load = value(r, t, "load");
    if (load >= 60 && load < 70)
      rows.push({
        second: t,
        load,
        vibration: value(r, t, "vibration"),
        temperature: value(r, t, "temperature"),
      });
  }
  return rows;
}
type Rows = ReturnType<typeof cutting>;

interface Summary {
  n: number;
  load: number;
  vibration: number;
  temperature: number;
}

function summary(rows: Rows): Summary | null {
  if (!rows.length) return null;
  const avg = (key: "load" | "vibration" | "temperature") =>
    rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
  return {
    n: rows.length,
    load: avg("load"),
    vibration: avg("vibration"),
    temperature: avg("temperature"),
  };
}

function differences(a: Summary, b: Summary) {
  return {
    load: Math.abs(a.load - b.load),
    temperature: Math.abs(a.temperature - b.temperature),
    vibration: Math.abs(a.vibration - b.vibration),
  };
}

function matchLoads(subject: Rows, control: Rows) {
  const bins: { lower: number; n: number; after: Summary; healthy: Summary }[] = [];
  for (let lower = 60; lower < 70; lower++) {
    const bin = (rows: Rows) => summary(rows.filter((row) => Math.floor(row.load) === lower));
    const after = bin(subject),
      healthy = bin(control);
    if (after && healthy) bins.push({ lower, n: Math.min(after.n, healthy.n), after, healthy });
  }
  const n = bins.reduce((sum, bin) => sum + bin.n, 0);
  if (!n) return null;
  function weighted(arm: "after" | "healthy") {
    const avg = (key: "load" | "vibration" | "temperature") =>
      bins.reduce((sum, bin) => sum + bin.n * bin[arm][key], 0) / n;
    return { n, load: avg("load"), vibration: avg("vibration"), temperature: avg("temperature") };
  }
  const after = weighted("after"),
    healthy = weighted("healthy");
  return { n, bins, after, healthy, delta: differences(after, healthy) };
}

function wear(r: Run) {
  return r.events.filter((e) => e.assetId === "cnc-op10" && e.fault === "bearing_wear");
}

function recoveryWindow(r: Run, c: Run, through: number, unavailable: string[]) {
  const start = through - comparisonSeconds;
  const prior = unavailable.length;
  const subject = cutting(r, start, through, unavailable);
  const control = cutting(c, start, through, unavailable);
  const gaps = unavailable.length - prior;
  const after = summary(subject),
    healthy = summary(control);
  const delta = after && healthy && differences(after, healthy);
  const matched = matchLoads(subject, control);
  const wearIn = [r, c]
    .filter((run) => {
      const events = wear(run);
      return (
        events.findLast((e) => e.second <= start)?.type === "fault:triggered" ||
        events.some((e) => e.second > start && e.second <= through && e.type === "fault:triggered")
      );
    })
    .map((run) => run.mode);
  const status =
    wearIn.length ||
    gaps ||
    !delta ||
    delta.load >= 2 ||
    !matched ||
    matched.n < minSupport ||
    matched.delta.load >= 2
      ? "inconclusive"
      : [delta, matched.delta].every((d) => d.temperature < 2 && d.vibration < 2)
        ? "recovered"
        : "not recovered";
  return { from: start + 1, through, gaps, wearIn, status, after, healthy, delta, matched };
}

function recheckWindow(r: Run, c: Run, unavailable: string[]) {
  let continuous = 0;
  for (let t = initialEnd + 1; t <= bearingEnd; t++) {
    const subject = probes(r, t, unavailable);
    const control = probes(c, t, unavailable);
    continuous = subject && control ? continuous + 1 : 0;
    if (continuous === comparisonSeconds) return recoveryWindow(r, c, t, unavailable);
  }
  return { status: "inconclusive", through: bearingEnd, continuous };
}

function onset(r: Run, unavailable: string[]) {
  const rows = cutting(r, 179, 380, unavailable);
  function phase(a: number, b: number) {
    const result = summary(rows.filter((s) => s.second > a && s.second <= b));
    if (!result) unavailable.push(`${r.mode}: no 60–70% load samples at seconds ${a + 1}–${b}`);
    return result;
  }
  return {
    peak: phase(290, 325),
    late: phase(340, 380),
    warningAt: rows.find((s) => s.second < 380 && s.vibration > 9)?.second ?? null,
  };
}

export function compareBearing(r: Run, c: Run) {
  const unavailable: string[] = [];
  const { peak, late, warningAt } = onset(r, unavailable);
  const { peak: base, late: reference, warningAt: controlWarningAt } = onset(c, unavailable);
  const completeOnset = unavailable.length === 0;
  const { after, healthy, ...initial } = recoveryWindow(r, c, initialEnd, unavailable);
  const recheck = initial.gaps ? recheckWindow(r, c, unavailable) : undefined;
  const events = wear(r);
  const clearedAt = events[1]?.type === "fault:cleared" ? events[1].second : null;
  const isolated =
    r.mode === "bearing" &&
    c.mode === "healthy" &&
    [r, c].every(
      (run) =>
        run.options?.isolateFaults &&
        run.options.spindleHours === bearingOptions.spindleHours &&
        run.spindleStage === run.spindleEndStage,
    ) &&
    r.spindleStage === c.spindleStage &&
    (r.spindleStage === "early_wear" || r.spindleStage === "degraded") &&
    events.length === 2 &&
    events[0]?.second === 250 &&
    events[0].type === "fault:triggered" &&
    clearedAt !== null &&
    !wear(c).length;
  return {
    verified: Boolean(
      isolated &&
        completeOnset &&
        peak &&
        base &&
        late &&
        reference &&
        warningAt &&
        warningAt > 250 &&
        !controlWarningAt &&
        clearedAt &&
        warningAt < clearedAt &&
        clearedAt <= initialEnd - comparisonSeconds &&
        peak.vibration > 2 * base.vibration &&
        late.temperature - reference.temperature > peak.temperature - base.temperature &&
        late.temperature - reference.temperature > 10 &&
        (recheck ?? initial).status === "recovered",
    ),
    isolated,
    initial,
    recheck,
    unavailable,
    warningAt,
    controlWarningAt,
    clearedAt,
    peak,
    base,
    late,
    reference,
    after,
    healthy,
    limit: `Both spindles must start at ${bearingOptions.spindleHours} h (maximum healthy 60 h plus early wear 14 h) and finish in the same lifecycle stage. Control means no injection, not a new spindle. Disable rate-only faults, not conditional trips or sensor gaps. Require >9 mm/s after 250 s and before 380 s at 60–70% load in the subject only. Timed expiry, not approved service. Only initial recovery gaps permit a fresh comparison: first continuous ${comparisonSeconds} s pair through ${bearingEnd} s. Require at least ${minSupport} shared samples per arm, weighting each 1 percentage-point load bin by its smaller count. Both raw and weighted differences must be below 2 percentage points, 2 °C and 2 mm/s.`,
  };
}
