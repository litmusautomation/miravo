import type { MemberScalar } from "@miravo/shared";
import { QA_STATES, type QaState, shippedMember } from "./lot-members.ts";
import { STATES } from "./members.ts";
import { loadingOpen, trailerDocked, trailerOf } from "./plant-flow-dock.ts";
import { inControl } from "./plant-flow-hold.ts";
import { cycleValues } from "./plant-flow-progress.ts";
import type { Flow, FlowStation, Lot } from "./plant-flow-types.ts";
import { curedS, ratioOf, unitsOf } from "./plant-flow-types.ts";

const HOUR = 3600;

function idealCycle(s: FlowStation): number {
  const config = s.stage.config;
  if (config.mode === "batch") return config.cycle_s / config.emit;
  if (config.mode === "rate") return 60 / config.rate_per_min;
  return config.dwell_s;
}

function lotValues(lot: Lot | undefined, count: number): [string, MemberScalar][] {
  return [
    ["lot_id", lot?.id ?? ""],
    ["lot_seq", lot?.seq ?? 0],
    ["product_code", lot?.product.code ?? ""],
    ["product_id", lot?.product.id ?? 0],
    ["lot_count", count],
  ];
}

/** Every member value a flow station publishes at `time`. */
export function stationValues(flow: Flow, s: FlowStation, time: number): Map<string, MemberScalar> {
  const stage = s.stage;
  const config = stage.config;
  const values = new Map<string, MemberScalar>([
    ["state", STATES.indexOf(s.state)],
    ["state_label", s.state],
    ["stop_reason", s.reason],
    ["good_count", s.good >>> 0],
    ["scrap_count", Math.round(s.scrap) >>> 0],
    ["ideal_cycle_time", idealCycle(s)],
    ["actual_cycle_time", s.actual],
    ["scheduled_time_s", s.scheduled],
    ["run_id", flow.runId],
    ...STATES.map((state) => [`time_${state}_s`, s.times.get(state) ?? 0] as const),
  ]);
  const head = stage.room[0];
  const lot = config.mode === "hold" ? head?.lot : s.work?.lot;
  const count =
    config.mode === "hold"
      ? Math.round((head?.units ?? 0) * ratioOf(stage))
      : s.work
        ? (s.counts.get(s.work.lot) ?? 0)
        : 0;
  for (const [name, value] of lotValues(lot, count)) values.set(name, value);
  values.set("last_lot_id", s.previous.lot?.id ?? "");
  values.set("last_lot_count", s.previous.n);
  if (stage.stock) {
    const { received, consumed } = stage.stock;
    values.set("stock_remaining", received - consumed);
    values.set("stock_received", received);
    values.set("stock_consumed", consumed);
  }
  if (config.mode === "batch" && config.inspection) {
    const result = s.lastInspection?.result;
    const reading = result?.readings.at(-1);
    values.set("inspection_serial_seq", s.lastInspection?.serialSeq ?? 0);
    values.set("inspection_measured_mm", reading?.measured ?? 0);
    values.set("inspection_lower_mm", result?.lower ?? 0);
    values.set("inspection_upper_mm", result?.upper ?? 0);
    values.set("inspection_attempt", reading?.attempt ?? 0);
    values.set("inspection_rejected", reading?.decision === "reject" ? 1 : 0);
  }
  if (stage.tracked) {
    const current = s.work?.serial;
    const last = s.lastSerial;
    values.set("serial_id", current?.serialId ?? "");
    values.set("serial_seq", current?.serialSeq ?? 0);
    values.set("last_serial_id", last?.serialId ?? "");
    values.set("last_serial_seq", last?.serialSeq ?? 0);
    values.set("last_serial_lot_id", last?.lotId ?? "");
    values.set("last_serial_lot_seq", last?.lotSeq ?? 0);
    values.set("last_serial_product_code", last?.productCode ?? "");
    values.set("last_serial_product_id", last?.productId ?? 0);
    values.set("last_serial_history", s.lastHistory ?? "[]");
  }
  if (config.mode !== "hold") {
    const [progress, length, units, gap] = cycleValues(s);
    values.set("cycle_progress", progress);
    values.set("cycle_length_s", length);
    values.set("cycle_input_units", units);
    values.set("cycle_input_gap", gap);
    values.set("short_cycles", s.shortCycles);
  }
  if (config.mode === "hold") {
    values.set("lots_held", stage.room.length);
    values.set("units_held", unitsOf(stage.room));
    values.set("oldest_lot_age_h", head ? Math.max(0, time - head.enteredAt) / HOUR : 0);
    values.set("oldest_lot_cured_h", head ? Math.max(0, curedS(head, time)) / HOUR : 0);
    values.set(
      "next_release_h",
      head ? Math.max(0, head.enteredAt + head.lost + config.dwell_s - time) / HOUR : 0,
    );
    values.set("cure_in_control", !config.control || inControl(s));
    values.set("cure_excursion_s", head?.excursion ?? 0);
    values.set("lots_flagged", stage.room.filter((r) => r.lot.flagged).length);
  }
  const release = config.release;
  if (release) {
    const waiting = stage.buffer[0];
    const qa = waiting?.lot.qa.get(stage.id);
    const status: QaState = !waiting ? "none" : qa ? qa.status : "awaiting";
    const decided = qa && qa.status !== "pending";
    const last = stage.lastDecision;
    values.set("qa_lot_id", waiting?.lot.id ?? "");
    values.set("qa_status", status);
    values.set("qa_status_code", QA_STATES.indexOf(status));
    values.set("lab_tests_passed", decided ? release.tests - qa.failed : 0);
    values.set("lab_tests_total", waiting ? release.tests : 0);
    values.set("lots_released", stage.released);
    values.set("lots_rejected", stage.rejected);
    values.set("last_decided_lot_id", last?.lotId ?? "");
    values.set("last_decision_status", last?.status ?? "none");
    values.set("last_decision_code", QA_STATES.indexOf(last?.status ?? "none"));
    values.set("last_decision_reason", last?.reason ?? "none");
    values.set("last_decision_time", last?.time ?? 0);
    values.set("last_decision_failed_mask", last?.failedMask ?? 0);
  }
  const trailer = trailerOf(stage);
  if (trailer) {
    values.set("trailer_docked", trailerDocked(flow, trailer, time) ? 1 : 0);
    values.set("loading_open", loadingOpen(flow, trailer, time) ? 1 : 0);
    values.set("shipment_seq", s.shipping.trailer + 1);
    values.set("units_staged", unitsOf(stage.buffer));
    if (trailer.destinations) {
      const chosen =
        s.shipping.trailer >= 0 ? trailer.destinations[s.shipping.destination] : undefined;
      values.set("last_destination", chosen?.id ?? "");
      values.set("last_destination_id", chosen ? s.shipping.destination + 1 : 0);
      for (const [i, d] of trailer.destinations.entries())
        values.set(shippedMember(d.id), s.shipping.totals[i] ?? 0);
    }
  }
  return values;
}
