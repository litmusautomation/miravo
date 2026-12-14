import { boostHz, demandStart, pulseSeconds, type Run, receiverTau, value } from "./trials-run.ts";

const earliest = demandStart + 3 * receiverTau;
const deadline = demandStart + 5 * receiverTau;

function settled(r: Run, end: number) {
  return [end - 1, end].every((t) => r.samples[t - 1]?.readings.airFlow === 0);
}
export function demandEnd(subject: Run, baseline: Run, stagger: Run) {
  for (let t = earliest; t < deadline; t++) {
    if ([subject, baseline, stagger].every((run) => settled(run, t))) return t;
  }
  return deadline;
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
  const packed = value(subject, endSecond, "packed");
  const resumed = subject.samples.some(
    (s) => s.second > endSecond && Number(s.readings.packed) > packed,
  );
  return {
    endSecond,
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
      resumed,
    peak,
    base,
    delayed,
    limit: `Ticks ${demandStart + 1}–${endSecond}; assumed USD 0.12/kWh, no demand charge or shift extrapolation. Same ${pulseSeconds} s recharge and ${boostHz} Hz boost, stagger the boost by one ${receiverTau} s receiver time constant. Hold pre-boost Hz otherwise. Compare after three constants through joint unload plus one grid tick, cap five. Require 99% of commanded air and coolant volume, and either 99% total discharge or final pressure within 0.05 bar or higher. Same-tick uplift does not replace the full-window peak test.`,
  };
}
