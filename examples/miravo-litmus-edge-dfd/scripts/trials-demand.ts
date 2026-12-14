import {
  boostHz,
  demandStart,
  inspectionSeconds,
  MissingMeasurement,
  pulseSeconds,
  type Run,
  receiverTau,
  value,
} from "./trials-run.ts";

const earliest = demandStart + 5 * receiverTau;

function settledAt(runs: Run[]) {
  for (let t = earliest; t <= demandStart + inspectionSeconds; t++) {
    if (runs.every((r) => value(r, t - 1, "airFlow") === 0 && value(r, t, "airFlow") === 0))
      return t;
  }
  return null;
}

function holdStart(r: Run) {
  const before = value(r, demandStart, "cut");
  for (let t = demandStart + 1; t <= r.seconds; t++) {
    if (value(r, t, "cut") > before) return t + 1;
  }
  throw new MissingMeasurement(`${r.mode}: no new roughing cut before inspection`);
}

function restart(r: Run, holdAt: number, release: number) {
  if (holdStart(r) !== holdAt) return null;
  const cut = value(r, demandStart, "cut") + 1;
  for (let t = holdAt; t <= release; t++) {
    if (value(r, t, "cut") !== cut || r.samples[t - 1]?.readings.state !== "down_planned")
      return null;
  }
  const pack = r.completions.find(
    (e) =>
      e.station === "robot-pack" &&
      e.disposition === "good" &&
      e.history[0]?.station === "cnc-op10" &&
      e.history[0].started >= release,
  );
  const packedAt = pack?.history.at(-1)?.handedOff;
  if (!pack || !packedAt || packedAt <= release) return null;
  const rough = r.completions.find((e) => e.station === "cnc-op10" && e.serialId === pack.serialId)
    ?.history[0];
  if (
    !rough ||
    rough.started !== pack.history[0]?.started ||
    !rough.handedOff ||
    rough.handedOff >= packedAt
  )
    return null;
  const t = Math.ceil(packedAt);
  if (value(r, t, "cut") <= cut || value(r, t, "packed") <= value(r, release, "packed"))
    return null;
  return { mode: r.mode, release, serial: pack.serialSeq, started: rough.started, packedAt };
}

function demand(r: Run, end: number) {
  const series = (key: "grid" | "airFlow" | "current" | "drivePower" | "frequency" | "flow") =>
    Array.from({ length: end - demandStart }, (_, i) => value(r, demandStart + 1 + i, key));
  const total = (xs: number[]) => xs.reduce((sum, x) => sum + x, 0);
  const kw = series("grid");
  const discharge = series("airFlow");
  const load = discharge.findIndex((x) => x > 0);
  const unload = discharge.findIndex((x, i) => load >= 0 && i > load && x === 0);
  const frequency = series("frequency");
  const current = series("current");
  const power = series("drivePower");
  const boost = frequency.flatMap((hz, i) => (hz === boostHz ? [i] : []));
  const peakKw = Math.max(...kw);
  const kwh = total(kw) / 3600;
  return {
    peakKw,
    maxDriveKw: Math.max(...power),
    peakAt: demandStart + 1 + kw.indexOf(peakKw),
    kwh,
    usd: kwh * 0.12,
    packed: value(r, end, "packed") - value(r, demandStart, "packed"),
    loaded: load < 0 ? null : demandStart + 1 + load,
    unloaded: unload < 0 ? null : demandStart + 1 + unload,
    rechargeFt3: total(discharge.slice(0, pulseSeconds)) / 60,
    deliveredFt3: total(discharge) / 60,
    finalBar: value(r, end, "pressure"),
    airAmpSeconds: total(current),
    driveKwSeconds: total(power),
    rechargeAmps: total(current.slice(0, pulseSeconds)) / pulseSeconds,
    rechargeDriveKw: total(power.slice(0, pulseSeconds)) / pulseSeconds,
    coolantM3: total(series("flow")) / 3600,
    boostSeconds: boost.length,
    overlapSeconds: boost.filter((i) => Number(discharge[i]) > 0).length,
    boostAt: boost.length ? demandStart + 1 + frequency.indexOf(boostHz) : null,
  };
}

function followsSchedule(r: Run, end: number, heldHz: number, boostStart?: number) {
  for (let t = demandStart; t <= end; t++) {
    const boosted = boostStart !== undefined && t > boostStart && t <= boostStart + pulseSeconds;
    if (r.samples[t - 1]?.setpointHz !== (boosted ? boostHz : heldHz)) return false;
  }
  return true;
}

function matched(reference: number, measured: number) {
  return reference > 0 && Math.abs(measured - reference) <= 0.01 * reference;
}

export function compareDemand(subject: Run, baseline: Run, stagger: Run) {
  const runs = [subject, baseline, stagger];
  const holdAt = holdStart(subject);
  const endSecond = holdAt + inspectionSeconds - 1;
  const peak = demand(subject, endSecond),
    base = demand(baseline, endSecond),
    delayed = demand(stagger, endSecond);
  const settled = settledAt(runs);
  const workMatched =
    matched(peak.rechargeFt3, delayed.rechargeFt3) &&
    matched(peak.deliveredFt3, delayed.deliveredFt3) &&
    matched(peak.coolantM3, delayed.coolantM3) &&
    peak.boostSeconds === pulseSeconds &&
    delayed.boostSeconds === pulseSeconds;
  const simultaneous =
    peak.overlapSeconds === pulseSeconds &&
    peak.rechargeAmps > base.rechargeAmps &&
    peak.rechargeDriveKw > base.rechargeDriveKw &&
    delayed.overlapSeconds === 0 &&
    Boolean(delayed.boostAt && delayed.unloaded && delayed.boostAt > delayed.unloaded);
  const coincidentGrid = Array.from({ length: pulseSeconds }, (_, i) => {
    const t = demandStart + 1 + i;
    return value(subject, t + 1, "grid") - value(baseline, t + 1, "grid");
  });
  const restarts = runs.map((r) => restart(r, holdAt, endSecond));
  const heldHz = subject.samples[demandStart - 1]?.setpointHz;
  const criteria = {
    setpointParity:
      typeof heldHz === "number" &&
      Number.isFinite(heldHz) &&
      followsSchedule(subject, endSecond, heldHz, demandStart) &&
      followsSchedule(baseline, endSecond, heldHz) &&
      followsSchedule(stagger, endSecond, heldHz, demandStart + receiverTau),
    workMatched,
    simultaneous,
    equalOutput: peak.packed > 0 && peak.packed === base.packed && peak.packed === delayed.packed,
    peakAboveBaseline: peak.peakKw > base.peakKw + 10,
    lowerStaggeredPeak: delayed.peakKw < peak.peakKw,
    peakDuringBoost:
      peak.peakAt > demandStart + 1 &&
      peak.peakAt <= demandStart + pulseSeconds + 1 &&
      peak.peakAt < holdAt,
    airCurrentIntegralAboveBaseline: peak.airAmpSeconds > base.airAmpSeconds,
    driveEnergyAboveBaseline: peak.driveKwSeconds > base.driveKwSeconds,
    driveWithinRating: [peak, delayed].every((x) => x.maxDriveKw <= 3),
    jointUnload: settled !== null,
    holdAndRestart: restarts.every(Boolean),
  };
  const failedCriteria = Object.entries(criteria).flatMap(([name, met]) => (met ? [] : [name]));
  return {
    endSecond,
    settledAt: settled,
    heldHz,
    holdAt,
    restarts,
    workMatched,
    simultaneous,
    boostGridDeltaKw: Math.max(...coincidentGrid),
    failedCriteria,
    verified: failedCriteria.length === 0,
    peak,
    base,
    delayed,
    limit: `Ticks ${demandStart + 1}–${endSecond}; assumed USD 0.12/kWh, no demand charge or shift extrapolation. Natural compressor cycling and no drive boost in the baseline. Peak and stagger use the same ${pulseSeconds} s recharge and ${boostHz} Hz boost, stagger the boost by one ${receiverTau} s receiver time constant. Require the same measured pre-boost setpoint otherwise on all three runs. All runs pause roughing for a ${inspectionSeconds} s first-piece check after the next good cut. Downstream drains. Compare through the full hold. Separately require joint unload for two ticks ending between seconds ${earliest} and ${demandStart + inspectionSeconds} and a new piece started and packed after restart in each run. Staggered recharge, total discharge and coolant volumes must each be within ±1% of concurrent. Report terminal pressure separately. Same-tick uplift does not replace the full-window peak test.`,
  };
}
