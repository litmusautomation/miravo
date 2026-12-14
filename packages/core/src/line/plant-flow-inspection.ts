import { type MemberDefinition, MiravoError } from "@miravo/shared";
import { definition } from "./member-definition.ts";
import type { Flow, FlowStation, Reading, Serial, Work } from "./plant-flow-types.ts";

const mm = { ...definition("Double"), unit: "mm" };
export const INSPECTION_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  ["inspection_serial_seq", definition("UInt32")],
  ["inspection_measured_mm", mm],
  ["inspection_lower_mm", mm],
  ["inspection_upper_mm", mm],
  ["inspection_attempt", definition("UInt16")],
  ["inspection_rejected", definition("UInt16")],
]);

export const dimensions = new WeakMap<Serial, { actual: number; lower: number; upper: number }>();

function noise(flow: Flow, s: FlowStation, sigma: number): number {
  if (!sigma) return 0;
  s.dimensionRng ??= flow.env.fork(s.id, "plant-flow-dimension");
  return s.dimensionRng?.nextGaussian(0, sigma) ?? 0;
}

export function wearStop(flow: Flow, s: FlowStation): string {
  const config = s.stage.config;
  if (config.mode !== "batch" || !config.machining) return "";
  return flow.env.readNumber(s.id, config.machining.wear_pct_member) === undefined
    ? "wear_unavailable"
    : "";
}

export function checkDimension(
  flow: Flow,
  s: FlowStation,
  work: Work,
  time: number,
): Reading["decision"] | "unavailable" {
  const config = s.stage.config;
  const serial = work.serial;
  if (!serial || config.mode !== "batch") return "accept";
  const { machining, inspection } = config;
  if (machining) {
    const recipe = machining.recipes.find((r) => r.product === work.lot.product.code);
    if (!recipe)
      throw new MiravoError("Missing machining recipe.", "Add a recipe for each product.");
    const wearMember = machining.wear_pct_member;
    const wearPct = flow.env.readNumber(s.id, wearMember);
    if (wearPct === undefined) return "unavailable";
    work.machining = Object.freeze({ wearMember, wearPct });
    dimensions.set(serial, {
      actual:
        recipe.nominal_mm +
        wearPct * machining.drift_mm_per_pct +
        noise(flow, s, machining.process_sigma_mm),
      lower: recipe.nominal_mm - recipe.tolerance_mm,
      upper: recipe.nominal_mm + recipe.tolerance_mm,
    });
  }
  if (!inspection) return "accept";
  const part = dimensions.get(serial);
  if (!part) throw new MiravoError("Missing part dimension.", "Route machining before inspection.");
  const { lower, upper } = part;
  const measured = part.actual + noise(flow, s, inspection.gauge_sigma_mm);
  const margin = Math.min(measured - lower, upper - measured);
  const attempt = work.inspection ? 2 : 1;
  const recheck =
    attempt === 1 && inspection.recheck_mm > 0 && Math.abs(margin) <= inspection.recheck_mm;
  const decision = recheck ? "recheck" : margin < 0 ? "reject" : "accept";
  const reading: Reading = Object.freeze({ attempt, time, measured, decision });
  const readings = Object.freeze([...(work.inspection?.readings ?? []), reading]);
  work.inspection = Object.freeze({ unit: "mm", lower, upper, readings });
  if (!recheck) s.lastInspection = { serialSeq: serial.serialSeq, result: work.inspection };
  return decision;
}
