import type { MemberDefinition } from "@miravo/shared";
import { definition } from "./member-definition.ts";
import type { FlowStation } from "./plant-flow-types.ts";
import { EPS } from "./plant-flow-types.ts";

/**
 * Cycle position of every non-hold plant-flow station, so a machine model can draw its phases
 * from the cycle the flow actually runs. Bind a model input to them (self-binding).
 * 0 while the station holds no work.
 */
export const CYCLE_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  /** Batch: elapsed share of the running cycle, 1 while its output waits for downstream room. Rate: share of the current `take` input units consumed (a source: of the lot). */
  ["cycle_progress", definition("Double")],
  /** Seconds the current cycle lasts at the station's present derate and cycle variation. */
  ["cycle_length_s", definition("Double")],
  /** Batch: input units the current cycle took (fewer than `take` for the last, partial pack of a lot). Rate: 0. */
  ["cycle_input_units", definition("Double")],
  /** Batch: input units short of full packs in the current cycle's input, nonzero only on the cycle that takes the last, short pack of an upstream batch stage (6 of 12 pouches in a carton is 0.5 cartons). */
  ["cycle_input_gap", definition("Double")],
  /** Batch: cycles completed with fewer than `take` input units (short packs), counted when the cycle completes, whatever QA later decides; 0 on a rate station. */
  ["short_cycles", definition("UInt32")],
]);

export const STOCK_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  ["stock_remaining", definition("UInt32")],
  ["stock_received", definition("UInt32")],
  ["stock_consumed", definition("UInt32")],
]);

/** `cycle_progress`, `cycle_length_s`, `cycle_input_units` and `cycle_input_gap` of a batch or rate station. */
export function cycleValues(s: FlowStation): readonly [number, number, number, number] {
  const config = s.stage.config;
  const w = s.work;
  if (!w || config.mode === "hold") return [0, 0, 0, 0];
  if (config.mode === "batch") {
    const length = (config.cycle_s * s.factor) / s.effects.derate;
    return [
      s.phase === "out" ? 1 : Math.min(1, Math.max(0, s.progress)),
      length,
      w.taken,
      w.inputGap,
    ];
  }
  const perSecond = (config.rate_per_min / 60) * s.effects.derate;
  const isSourceStage = s.stage.upstream.length === 0;
  if (isSourceStage) {
    const done = w.planned > 0 ? (w.outWhole + w.acc) / w.planned : 0;
    return [Math.min(1, done), perSecond > EPS ? w.planned / perSecond : 0, 0, 0];
  }
  const portion = (w.taken / config.take) % 1;
  return [portion, perSecond > EPS ? config.emit / perSecond : 0, 0, 0];
}
