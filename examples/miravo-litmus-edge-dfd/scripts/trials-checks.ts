import type { Recording } from "./evidence.ts";
import type { Case, Channel, Run } from "./trials-run.ts";

export class MissingMeasurement extends Error {}

function gap(r: Run, t: number, key: Channel) {
  const quality = r.samples[t - 1]?.bad.includes(key) ? "bad" : "missing";
  return `${r.mode}: ${quality} ${key} at second ${t}`;
}
function value(r: Run, t: number, key: Channel) {
  const n = r.samples[t - 1]?.readings[key];
  if (typeof n !== "number" || !Number.isFinite(n)) throw new MissingMeasurement(gap(r, t, key));
  return n;
}
function first(r: Run, after: number, match: (s: Run["samples"][number]) => boolean) {
  return r.samples.find((s) => s.second > after && match(s))?.second ?? null;
}
function packed(r: Run, t: number) {
  return value(r, t, "packed");
}
function resumed(r: Run, t: number) {
  return first(r, t, (s) => Number(s.readings.packed) > packed(r, t));
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function cutting(r: Run, a: number, b: number, unavailable: string[]) {
  const rows: Run["samples"] = [];
  const start = unavailable.length;
  for (const sample of r.samples.slice(a, b)) {
    const { load } = sample.readings;
    if (typeof load === "number" && (load < 60 || load >= 70)) continue;
    const missing = (["load", "vibration", "temperature"] as const).filter(
      (key) => !Number.isFinite(sample.readings[key]),
    );
    for (const key of missing) unavailable.push(gap(r, sample.second, key));
    if (!missing.length) rows.push(sample);
  }
  if (!rows.length)
    throw new MissingMeasurement(
      unavailable[start] ?? `${r.mode}: no 60–70% load samples at seconds ${a + 1}–${b}`,
    );
  function avg(key: Channel) {
    return mean(rows.map((s) => value(r, s.second, key)));
  }
  return {
    n: rows.length,
    vibration: avg("vibration"),
    temperature: avg("temperature"),
    load: avg("load"),
  };
}
export const demandEnd = 385;
function demand(r: Run) {
  const rows = r.samples.slice(265, demandEnd);
  const kw = rows.map((s) => value(r, s.second, "grid"));
  const start = r.mode === "stagger" ? 280 : 265;
  const loaded = rows.find((s) => s.second > start && value(r, s.second, "airFlow") > 0)?.second;
  const unloaded =
    loaded && rows.find((s) => s.second > loaded && value(r, s.second, "airFlow") === 0)?.second;
  const discharge = (from: number, to: number) =>
    r.samples.slice(from, to).reduce((sum, s) => sum + value(r, s.second, "airFlow"), 0) / 60;
  const peakKw = Math.max(...kw);
  const kwh = kw.reduce((a, b) => a + b, 0) / 3600;
  return {
    peakKw,
    peakAt: 266 + kw.indexOf(peakKw),
    kwh,
    usd: kwh * 0.12,
    packed: packed(r, demandEnd) - packed(r, 265),
    loaded,
    unloaded,
    rechargeFt3: discharge(start, start + 22),
    deliveredFt3: discharge(265, demandEnd),
    finalBar: value(r, demandEnd, "pressure"),
    airAmpSeconds: rows.reduce((a, s) => a + value(r, s.second, "current"), 0),
    driveKwSeconds: rows.reduce((a, s) => a + value(r, s.second, "drivePower"), 0),
  };
}
function quality(r: Run, a: number, b: number) {
  const rows = r.completions.filter(
    (e) => e.station === "conveyor-inspect" && e.serialSeq >= a && e.serialSeq <= b,
  );
  const offsets = rows.map((e) => {
    const gauge = e.history.at(-1)?.inspection;
    const measured = gauge?.readings.at(-1)?.measured;
    if (!gauge || measured === undefined)
      throw new MissingMeasurement(`${r.mode}: missing gauge readings for ${e.serialId}`);
    return measured - (gauge.upper + gauge.lower) / 2;
  });
  return {
    n: rows.length,
    offsetMm: mean(offsets),
    rejectRate: rows.filter((e) => e.disposition === "scrap").length / rows.length,
    wearPct: mean(rows.map((e) => Number(e.history[0]?.machining?.wearPct))),
    lastAt: rows.at(-1)?.history.at(-1)?.finished,
  };
}
function audit(r: Run) {
  const dimensions = new Map(
    r.completions
      .filter((e) => e.station === "cnc-op10")
      .map((e) => [e.serialId, e.trueDimensionMm]),
  );
  const packedA = r.completions.filter(
    (e) => e.lotSeq === 1 && e.station === "robot-pack" && e.disposition === "good",
  );
  const escapes = packedA
    .filter((e) => {
      const gauge = e.history.find((h) => h.inspection)?.inspection;
      const actual = dimensions.get(e.serialId);
      const decision = gauge?.readings.at(-1)?.decision;
      if (!gauge || actual === undefined || !decision)
        throw new MissingMeasurement(`${r.mode}: missing inspection trace for ${e.serialId}`);
      if (decision !== "accept") throw new Error(`Reconcile packed rejection ${e.serialId}.`);
      return actual < gauge.lower || actual > gauge.upper;
    })
    .map((e) => e.serialId);
  const scrap = r.completions
    .filter((e) => e.lotSeq === 1 && e.disposition === "scrap")
    .map((e) => e.serialId);
  const stock = packedA.map((e) => e.serialId);
  return {
    escapes,
    proposedHolds: escapes.length ? stock : [],
    scrap,
    packed: stock.length,
    reconciled: new Set([...stock, ...scrap]).size === 400 && stock.length + scrap.length === 400,
  };
}
function setup(r: Run) {
  const rows = r.samples.filter((s) => s.setup);
  const boundary = r.completions.find((e) => e.station === "cnc-op10" && e.serialSeq === 400)
    ?.history[0]?.finished;
  const drain = Math.max(
    ...r.completions.filter((e) => e.lotSeq === 1).map((e) => e.history.at(-1)?.handedOff ?? 0),
  );
  const next = r.completions.find((e) => e.station === "cnc-op10" && e.serialSeq === 401)
    ?.history[0];
  const part = r.completions.find(
    (e) => e.station === "robot-pack" && e.disposition === "good" && e.lotSeq === 2,
  );
  const gauge = part?.history.find((h) => h.inspection)?.inspection;
  const actual = r.completions.find(
    (e) => e.station === "cnc-op10" && e.serialId === part?.serialId,
  )?.trueDimensionMm;
  return {
    boundary,
    drain,
    nextStart: next?.started,
    firstPacked: part?.serialId,
    packedAt: part?.history.at(-1)?.handedOff,
    verified: Boolean(
      boundary &&
        next &&
        Math.abs(next.started - boundary - 900) < 0.001 &&
        drain > boundary &&
        drain < next.started &&
        rows.length &&
        rows.every((s) => s.readings.state === "down_planned") &&
        part?.productCode === "DET-B" &&
        gauge?.lower === 41.98 &&
        gauge.upper === 42.02 &&
        actual !== undefined &&
        actual >= gauge.lower &&
        actual <= gauge.upper,
    ),
  };
}
export function check(id: Case, r: Run, c: Run, recording: Recording, stagger?: Run) {
  const before = r.mode === "scheduled" ? 14500 : id === "08" ? 265 : 250;
  const initial = (x: Run) => JSON.stringify(x.samples.filter((s) => s.second <= before));
  for (const pair of stagger ? [c, stagger] : [c]) {
    if (
      r.digest !== pair.digest ||
      r.seed !== pair.seed ||
      r.runId === pair.runId ||
      initial(r) !== initial(pair)
    )
      throw new Error("Match independent Detroit runs before intervention.");
  }
  switch (id) {
    case "normal":
    case "ambiguous":
    case "01": {
      const { lowAt, stoppedAt, restoredAt, clearedAt, resumedAt } = r.recovery;
      const normal = !c.recovery.lowAt && !c.recovery.stoppedAt && packed(c, 720) > packed(c, 250);
      const response =
        lowAt &&
        lowAt > 250 &&
        stoppedAt &&
        stoppedAt > lowAt &&
        value(r, stoppedAt, "pressure") < 6.5 &&
        restoredAt &&
        restoredAt > stoppedAt &&
        clearedAt &&
        resumedAt &&
        resumedAt > restoredAt;
      return {
        verified:
          normal &&
          (id === "normal"
            ? !lowAt && !stoppedAt && packed(r, 720) > packed(r, 250)
            : Boolean(response)),
        ...r.recovery,
        packedDeltaAt720: packed(r, 720) - packed(c, 720),
        limit:
          id === "ambiguous"
            ? "Pressure only: cause, downstream state and impact unknown."
            : "Stop criterion: press air loss or robot misgrip under low pressure. No Edge incident or service request.",
      };
    }
    case "02": {
      const delta = packed(r, 430) - packed(r, 250);
      const routes = ["pump-coolant", "conveyor-inspect"].map((asset) => {
        const times = recording.observations
          .filter((o) => o.asset === asset && o.quality === "good")
          .map((o) => (Date.parse(o.observedAt) - Date.parse(recording.catalog.startedAt)) / 1000);
        return { asset, last: times.findLast((t) => t <= 250), next: times.find((t) => t > 250) };
      });
      return {
        verified:
          delta > 0 &&
          routes.every((x) => x.last === 250 && x.next === 431) &&
          JSON.stringify(r.samples) === JSON.stringify(c.samples),
        packedDuringGap: delta,
        routes,
        limit: "Observation omission only; no broker, retained-message or reconnect test.",
      };
    }
    case "03": {
      const unavailable: string[] = [];
      const peak = cutting(r, 290, 325, unavailable),
        base = cutting(c, 290, 325, unavailable),
        late = cutting(r, 340, 380, unavailable),
        reference = cutting(c, 340, 380, unavailable),
        after = cutting(r, 1600, 2200, unavailable),
        healthy = cutting(c, 1600, 2200, unavailable);
      const warningAt = first(
        r,
        250,
        (s) =>
          Number(s.readings.load) >= 60 &&
          Number(s.readings.load) < 70 &&
          Number(s.readings.vibration) > 9,
      );
      return {
        verified: Boolean(
          !unavailable.length &&
            warningAt &&
            warningAt < 380 &&
            peak.vibration > 2 * base.vibration &&
            late.temperature - reference.temperature > peak.temperature - base.temperature &&
            late.temperature - reference.temperature > 10 &&
            Math.abs(after.temperature - healthy.temperature) < 2 &&
            Math.abs(after.vibration - healthy.vibration) < 2 &&
            Math.abs(after.load - healthy.load) < 2,
        ),
        unavailable,
        warningAt,
        peak,
        base,
        late,
        reference,
        after,
        healthy,
        limit:
          "Local 9 mm/s threshold. Complete rows only; gaps block verification. Timed fault expiry, not approved service.",
      };
    }
    case "04": {
      const fresh = quality(r, 1, 80),
        worn = quality(r, 321, 400),
        early = quality(c, 321, 400),
        next = quality(r, 401, 440);
      return {
        verified:
          [fresh, early, next].every(
            (x) =>
              x.n > 35 &&
              x.wearPct < 5 &&
              x.offsetMm < worn.offsetMm - 0.006 &&
              x.rejectRate < worn.rejectRate,
          ) &&
          worn.n > 70 &&
          worn.wearPct > 10,
        fresh,
        worn,
        early,
        next,
        limit: "Early break reset vs scheduled insert reset; next lot uses a different recipe.",
      };
    }
    case "05":
    case "10": {
      const lost = first(r, 250, (s) => s.readings.flow === 0);
      const warm = first(r, 250, (s) => s.inhibited);
      const restored = first(r, lost ?? Infinity, (s) => Number(s.readings.flow) > 5);
      const stable = first(
        r,
        restored ?? Infinity,
        (s) => typeof s.readings.sump === "number" && s.readings.sump < 26 && !s.inhibited,
      );
      const output = stable && resumed(r, stable);
      const cleared = r.events.find(
        (e) =>
          e.type === "fault:cleared" &&
          e.assetId === "vfd-001" &&
          e.fault === (id === "10" ? "input_phase_loss" : "overcurrent"),
      )?.second;
      return {
        verified: Boolean(
          lost &&
            warm &&
            warm > lost &&
            restored &&
            restored > warm &&
            cleared &&
            cleared <= restored &&
            (id !== "10" || cleared === 1451) &&
            stable &&
            output &&
            !c.samples.some((s) => s.inhibited),
        ),
        lost,
        cleared,
        warm,
        restored,
        stable,
        output,
        limit:
          id === "10"
            ? "Automatic phase-loss repair only. No operator approval, request or replay test."
            : "Drive trip cleared in memory.",
      };
    }
    case "06": {
      const scheduled = setup(r),
        early = setup(c);
      return {
        verified: scheduled.verified && early.verified,
        scheduled,
        early,
        limit: "Same scheduled boundary with both insert policies, not a no-setup counterfactual.",
      };
    }
    case "07": {
      const scheduled = audit(r),
        early = audit(c);
      return {
        verified:
          scheduled.reconciled &&
          early.reconciled &&
          scheduled.escapes.length > 0 &&
          early.escapes.length === 0 &&
          scheduled.proposedHolds.length > scheduled.escapes.length,
        scheduled,
        early,
        auditAt: r.seconds,
        limit:
          "Private dimensional comparison only. No independent later gauge reading or stock write. Operator cannot confirm an escape.",
      };
    }
    case "08": {
      if (!stagger) throw new Error("Run the staggered comparison.");
      const peak = demand(r),
        base = demand(c),
        delayed = demand(stagger);
      const workMatched = Boolean(
        peak.unloaded &&
          delayed.unloaded &&
          peak.rechargeFt3 > 0 &&
          delayed.rechargeFt3 >= 0.99 * peak.rechargeFt3 &&
          (delayed.deliveredFt3 >= 0.99 * peak.deliveredFt3 ||
            delayed.finalBar >= peak.finalBar - 0.05),
      );
      return {
        endSecond: demandEnd,
        workMatched,
        verified:
          workMatched &&
          peak.packed > 0 &&
          peak.packed === base.packed &&
          peak.packed === delayed.packed &&
          peak.peakKw > base.peakKw + 10 &&
          delayed.peakKw < peak.peakKw &&
          peak.airAmpSeconds > base.airAmpSeconds &&
          peak.driveKwSeconds > base.driveKwSeconds &&
          Boolean(resumed(r, demandEnd)),
        peak,
        base,
        delayed,
        limit: `Ticks 266–${demandEnd}; assumed USD 0.12/kWh, no demand charge or shift extrapolation. Both recharge commands last 22 s, stagger delayed 15 s. Require both unloads, at least 99% of commanded-window volume and either 99% of total discharge or final pressure within 0.05 bar or higher.`,
      };
    }
    case "09": {
      const outage = r.samples.slice(250, 310);
      const essential = first(r, 250, (s) => s.readings.generated === 5);
      const utilities = first(
        r,
        250,
        (s) =>
          Number(s.readings.generated) > 5 &&
          Math.abs(Number(s.readings.unserved) - Number(s.readings.production)) < 0.01,
      );
      const grid = first(r, 310, (s) => Number(s.readings.grid) > 0 && s.readings.unserved === 0);
      const cool = first(r, grid ?? Infinity, (s) => s.readings.fuelRate === 0);
      const output = grid && resumed(r, grid);
      return {
        verified: Boolean(
          outage.every((s) => s.readings.grid === 0 && Number(s.readings.unserved) > 0) &&
            packed(r, 310) === packed(r, 250) &&
            essential &&
            essential > 257 &&
            utilities &&
            utilities > essential &&
            utilities <= 310 &&
            value(r, 310, "fuel") > value(r, 250, "fuel") &&
            grid &&
            grid > 325 &&
            cool &&
            output,
        ),
        essential,
        utilities,
        grid,
        cool,
        output,
      };
    }
    default: {
      const exhaustive: never = id;
      throw new Error(`Select a supported case instead of ${exhaustive}.`);
    }
  }
}
