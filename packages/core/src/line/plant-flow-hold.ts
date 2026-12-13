import { count, deliver, ledgerOf, purgeRejected, releasable } from "./plant-flow-material.ts";
import {
  curedS,
  EPS,
  type Flow,
  type FlowStation,
  ratioOf,
  setState,
  unitsOf,
} from "./plant-flow-types.ts";
import { resolveState } from "./resolve-state.ts";

/** A hold room runs through a full or empty room: it only stops for a fault or a manual stop. */
export function roomRuns(s: FlowStation): boolean {
  return holdRuns(s.state);
}

/** `roomRuns` for a state read back from a published `state_label`. */
export function holdRuns(state: unknown): boolean {
  return state !== "down_planned" && state !== "down_unplanned";
}

/** A cure-controlled room is in control while it runs and none of its control faults is active. */
export function inControl(s: FlowStation): boolean {
  return !s.uncontrolled && roomRuns(s);
}

/**
 * A hold room ignores shifts and breaks: lots enter FIFO while capacity allows and leave FIFO no
 * sooner than `dwell_s` of qualifying cure after entering, when a downstream stage has room. Without
 * `control` every second qualifies; with it, only seconds in which the room runs and none of its
 * control faults is active.
 */
export function settleHold(flow: Flow, s: FlowStation, time: number): boolean {
  const stage = s.stage;
  const config = stage.config;
  if (config.mode !== "hold") return false;
  const gate = resolveState({
    scheduled: true,
    planned: flow.env.manualStop(s.id) ? "manual_stop" : "",
    fault: s.effects.stop,
    blocked: false,
    starved: false,
  });
  if (gate.state !== "running") {
    setState(s, gate.state, gate.reason);
    return false;
  }
  let changed = purgeRejected(stage);
  for (let head = stage.buffer[0]; head && releasable(stage, head); head = stage.buffer[0]) {
    if (stage.room.length > 0 && unitsOf(stage.room) + head.units > config.capacity + EPS) break;
    stage.buffer.shift();
    head.enteredAt = time;
    head.lost = 0;
    head.excursion = 0;
    stage.room.push(head);
    const ledger = ledgerOf(head.lot, stage);
    ledger.taken += head.units;
    ledger.firstIn ??= time;
    changed = true;
  }
  const first = stage.room[0];
  let blocked = false;
  if (first && curedS(first, time) >= config.dwell_s - EPS) {
    const out = Math.round(first.units * ratioOf(stage));
    const readyAt = first.enteredAt + first.lost + config.dwell_s;
    if (deliver(s, first.lot, out, time, readyAt, first.gap * ratioOf(stage))) {
      stage.room.shift();
      s.good += out;
      count(s, first.lot, out);
      s.actual = time - first.enteredAt;
      changed = true;
    } else blocked = true;
  }
  if (blocked) setState(s, "blocked", "blocked");
  else if (stage.room.length === 0) {
    const head = stage.buffer[0];
    setState(s, "starved", head && !releasable(stage, head) ? "qa_hold" : "starved");
  } else setState(s, "running", "");
  return changed;
}
