import type { Recording } from "./evidence.ts";
import type { Case } from "./trials.ts";
import { compareBearing } from "./trials-bearing.ts";
import { compareDemand } from "./trials-demand.ts";
import { type Channel, demandStart, MissingMeasurement, type Run, value } from "./trials-run.ts";

function requireSamples(r: Run, from: number, through: number, keys: Channel[]) {
  for (let t = from; t <= through; t++) for (const key of keys) value(r, t, key);
}

function first(r: Run, after: number, match: (s: Run["samples"][number]) => boolean) {
  return r.samples.find((s) => s.second > after && match(s))?.second ?? null;
}
function packed(r: Run, t: number) {
  return value(r, t, "packed");
}
function resumed(r: Run, t: number) {
  const before = packed(r, t);
  return first(r, t, (s) => packed(r, s.second) > before);
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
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
  const before = r.mode === "scheduled" ? 14500 : id === "08" ? demandStart : 250;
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
      for (const arm of [r, c]) requireSamples(arm, 1, 720, ["pressure", "packed"]);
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
    case "03":
      return compareBearing(r, c);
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
      for (const arm of [r, c]) requireSamples(arm, 1, 2200, ["flow", "sump", "packed"]);
      const isolated = [r, c].every(
        (arm) => arm.options?.isolateFaults && arm.options.isolatePumpFlowGaps,
      );
      const lost = first(r, 250, (s) => s.readings.flow === 0);
      const warm = first(r, 250, (s) => s.inhibited);
      const restored = first(r, lost ?? Infinity, (s) => value(r, s.second, "flow") > 5);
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
          isolated &&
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
        isolated,
        lost,
        cleared,
        warm,
        restored,
        stable,
        output,
        limit:
          "Both arms isolate rate-only equipment faults and stochastic pump flow dropouts before startup. Conditional trips, sensor noise and quantization remain. Require continuous flow, sump and pack evidence for all 2200 seconds. " +
          (id === "10"
            ? "Automatic phase-loss repair only. No operator approval, request or replay test."
            : "Drive trip cleared in memory."),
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
      return compareDemand(r, c, stagger);
    }
    case "09": {
      requireSamples(r, 250, 310, [
        "grid",
        "generated",
        "production",
        "unserved",
        "fuel",
        "packed",
      ]);
      const outage = r.samples.slice(250, 310);
      const essential = first(r, 250, (s) => s.readings.generated === 5);
      const utilities = first(
        r,
        250,
        (s) =>
          s.second <= 310 &&
          value(r, s.second, "generated") > 5 &&
          Math.abs(value(r, s.second, "unserved") - value(r, s.second, "production")) < 0.01,
      );
      const grid = first(
        r,
        310,
        (s) => value(r, s.second, "grid") > 0 && value(r, s.second, "unserved") === 0,
      );
      const cool = first(r, grid ?? Infinity, (s) => value(r, s.second, "fuelRate") === 0);
      const output = grid && resumed(r, grid);
      return {
        verified: Boolean(
          outage.every((s) => s.readings.grid === 0 && value(r, s.second, "unserved") > 0) &&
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
