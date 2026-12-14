import {
  boostHz,
  demandStart,
  inspectionSeconds,
  pulseSeconds,
  type Run,
  receiverTau,
  value,
} from "./trials-run.ts";

const earliest = demandStart + 5 * receiverTau;
const deadline = demandStart + inspectionSeconds;

function settled(r: Run, end: number) {
  return [end - 1, end].every((t) => r.samples[t - 1]?.readings.airFlow === 0);
}
export function demandEnd(subject: Run, baseline: Run, stagger: Run) {
  for (let t = earliest; t < deadline; t++) {
    if ([subject, baseline, stagger].every((run) => settled(run, t))) return t;
  }
  return deadline;
}

function restart(r: Run, holdAt: number, end: number) {
  const release = holdAt + inspectionSeconds - 1;
  const hold = r.samples.slice(holdAt - 1, release);
  const cut = value(r, demandStart, "cut") + 1;
  if (
    hold.length !== inspectionSeconds ||
    !hold.every((s) => s.readings.state === "down_planned" && s.readings.cut === cut)
  )
    return null;
  const pack = r.completions.find(
    (e) =>
      e.station === "robot-pack" &&
      e.disposition === "good" &&
      e.history[0]?.station === "cnc-op10" &&
      e.history[0].started >= release,
  );
  const packedAt = pack?.history.at(-1)?.handedOff;
  if (!pack || !packedAt || packedAt <= release) return null;
  const t = Math.ceil(packedAt);
  if (value(r, t, "cut") <= cut || value(r, t, "packed") <= value(r, end, "packed")) return null;
  return { mode: r.mode, release, serial: pack.serialSeq, packedAt };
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
    settled: settled(r, end),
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

export function compareDemand(subject: Run, baseline: Run, stagger: Run) {
  const endSecond = demandEnd(subject, baseline, stagger);
  const peak = demand(subject, endSecond),
    base = demand(baseline, endSecond),
    delayed = demand(stagger, endSecond);
  const workMatched = Boolean(
    peak.settled &&
      base.settled &&
      delayed.settled &&
      peak.unloaded &&
      delayed.unloaded &&
      peak.rechargeFt3 > 0 &&
      delayed.rechargeFt3 >= 0.99 * peak.rechargeFt3 &&
      (delayed.deliveredFt3 >= 0.99 * peak.deliveredFt3 ||
        delayed.finalBar >= peak.finalBar - 0.05) &&
      peak.boostSeconds === pulseSeconds &&
      delayed.boostSeconds === pulseSeconds &&
      peak.coolantM3 > 0 &&
      delayed.coolantM3 >= 0.99 * peak.coolantM3,
  );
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
  const holdAt = subject.samples.find(
    (s) => s.second > demandStart && s.readings.state === "down_planned",
  )?.second;
  const restarts = holdAt
    ? [subject, baseline, stagger].map((r) => restart(r, holdAt, endSecond))
    : [];
  return {
    endSecond,
    holdAt,
    restarts,
    workMatched,
    simultaneous,
    boostGridDeltaKw: Math.max(...coincidentGrid),
    verified:
      workMatched &&
      simultaneous &&
      peak.packed > 0 &&
      peak.packed === base.packed &&
      peak.packed === delayed.packed &&
      peak.peakKw > base.peakKw + 10 &&
      delayed.peakKw < peak.peakKw &&
      peak.peakAt > demandStart + 1 &&
      peak.peakAt <= demandStart + pulseSeconds + 1 &&
      peak.airAmpSeconds > base.airAmpSeconds &&
      peak.driveKwSeconds > base.driveKwSeconds &&
      [peak, delayed].every((x) => x.maxDriveKw <= 3) &&
      holdAt !== undefined &&
      peak.peakAt < holdAt &&
      holdAt <= endSecond &&
      restarts.every(Boolean),
    peak,
    base,
    delayed,
    limit: `Ticks ${demandStart + 1}–${endSecond}; assumed USD 0.12/kWh, no demand charge or shift extrapolation. Natural utilities in the baseline. Peak and stagger use the same ${pulseSeconds} s recharge and ${boostHz} Hz boost, stagger the boost by one ${receiverTau} s receiver time constant. Hold pre-boost Hz otherwise. All runs pause roughing for a ${inspectionSeconds} s first-piece check after the next good cut. Downstream drains. Compare after five constants through joint unload plus one grid tick, cap ${inspectionSeconds} s. Verify a new piece started and packed after restart separately. Require 99% of commanded air and coolant volume, and either 99% total discharge or final pressure within 0.05 bar or higher. Same-tick uplift does not replace the full-window peak test.`,
  };
}
