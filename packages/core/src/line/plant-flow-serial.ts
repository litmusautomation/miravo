import { dimensions } from "./plant-flow-inspection.ts";
import { peekScheduled, startClean } from "./plant-flow-material.ts";
import {
  type Flow,
  type FlowStation,
  isSource,
  type SerialCompletion,
  type Work,
} from "./plant-flow-types.ts";

export function completeSerial(
  flow: Flow,
  s: FlowStation,
  work: Work,
  handedOff: number | null,
): void {
  const { serial, lot } = work;
  if (!serial) return;
  const disposition = handedOff === null ? "scrap" : "good";
  const step = Object.freeze({
    station: s.id,
    started: s.started,
    finished: work.readyAt,
    disposition,
    handedOff,
    ...(work.machining && { machining: work.machining }),
    ...(work.inspection && { inspection: work.inspection }),
  });
  serial.history = Object.freeze([...serial.history, step]);
  const completion: SerialCompletion = {
    ...serial,
    flow: flow.name,
    runId: flow.runId,
    station: s.id,
    disposition,
    lotId: lot.id,
    lotSeq: lot.seq,
    productCode: lot.product.code,
    productId: lot.product.id,
  };
  const dimension = dimensions.get(serial);
  if (dimension) Object.defineProperty(completion, "trueDimensionMm", { value: dimension.actual });
  Object.freeze(completion);
  if (disposition === "good") {
    s.lastSerial = completion;
    s.lastHistory = JSON.stringify(completion.history);
  }
  const time = handedOff ?? work.readyAt;
  for (const rule of flow.shifts?.changeovers ?? []) {
    if (rule.station !== s.id || (s.good + s.scrap) % rule.every_parts !== 0) continue;
    if (isSource(s.stage) && !s.openLot && !s.cleaned) startClean(s, peekScheduled(flow), time);
    s.cleanUntil = Math.max(s.cleanUntil, time + rule.minutes * 60);
    if (rule.resets) flow.env.resetMembers(s.id, rule.resets, time);
  }
  flow.env.completed(completion);
}
