import type { Flow, FlowStation, SerialCompletion, Work } from "./plant-flow-types.ts";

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
  });
  serial.history = Object.freeze([...serial.history, step]);
  const completion: SerialCompletion = Object.freeze({
    ...serial,
    flow: flow.name,
    runId: flow.runId,
    station: s.id,
    disposition,
    lotId: lot.id,
    lotSeq: lot.seq,
    productCode: lot.product.code,
    productId: lot.product.id,
  });
  if (disposition === "good") {
    s.lastSerial = completion;
    s.lastHistory = JSON.stringify(completion.history);
  }
  flow.env.completed(completion);
}
