import type { MemberDefinition } from "@miravo/shared";
import { definition } from "./member-definition.ts";

/**
 * Members every plant-flow station publishes on top of `PRODUCTION_MEMBERS`. Empty string or 0
 * while the station holds no lot. String ids have numeric twins because Modbus carries no strings.
 */
export const LOT_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  ["lot_id", definition("String")],
  ["lot_seq", definition("UInt32")],
  ["product_code", definition("String")],
  ["product_id", definition("UInt16")],
  /** Output units this station has emitted for the lot it is working on, across all its cycles. */
  ["lot_count", definition("UInt32")],
  /** The lot this station finished before the one it works on (or last worked on, when idle). */
  ["last_lot_id", definition("String")],
  /** Output units the station emitted for `last_lot_id`, whole lot. */
  ["last_lot_count", definition("UInt32")],
]);

/** Last successful handoff, independent of both current work and the last closed lot. */
export const SERIAL_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  ["serial_id", definition("String")],
  ["serial_seq", definition("UInt32")],
  ["last_serial_id", definition("String")],
  ["last_serial_seq", definition("UInt32")],
  ["last_serial_lot_id", definition("String")],
  ["last_serial_lot_seq", definition("UInt32")],
  ["last_serial_product_code", definition("String")],
  ["last_serial_product_id", definition("UInt16")],
  ["last_serial_history", { ...definition("String"), unboundedString: true }],
]);

/** Extra members of a hold stage's room (curing room, fermentation room, proofer). */
export const HOLD_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  ["lots_held", definition("UInt32")],
  ["units_held", definition("Double")],
  /** Wall-clock hours the oldest lot has been in the room. */
  ["oldest_lot_age_h", definition("Double")],
  /** Qualifying cure hours of the oldest lot: residence less any time out of cure control. */
  ["oldest_lot_cured_h", definition("Double")],
  /** Hours until the oldest lot completes its dwell, if the room stays in control. */
  ["next_release_h", definition("Double")],
  /** True while the room runs with no active cure-control fault. */
  ["cure_in_control", definition("Boolean")],
  /** Seconds the current loss of cure control has lasted for the oldest lot. */
  ["cure_excursion_s", definition("Double")],
  /** Lots in the room flagged for a loss of control longer than the limit; QA rejects them. */
  ["lots_flagged", definition("UInt32")],
]);

/**
 * QA state of the lot at the head of a stage's input buffer. `awaiting`: the lot's tests have not
 * started because the stage that makes it is still working on it. `pending`: under review.
 * The numeric codes are stable: new states are appended.
 */
export const QA_STATES = ["none", "pending", "released", "rejected", "awaiting"] as const;
export type QaState = (typeof QA_STATES)[number];

/**
 * Extra members of a stage with `release` (lab tests and QA release). The `qa_*` and `lab_*` members
 * follow the head of the queue; the `last_decision_*` members keep the most recent decision, whatever
 * lot it was, until the next one. Lab outcomes are a bitmask: bit i (value 2^i) is set when lab
 * test i + 1 failed, so 0 means every test passed. `lab_tests_passed` is known only once the lot is
 * decided (0 before).
 */
export const RELEASE_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  ["qa_lot_id", definition("String")],
  ["qa_status", definition("String")],
  ["qa_status_code", definition("UInt16")],
  ["lab_tests_passed", definition("UInt16")],
  ["lab_tests_total", definition("UInt16")],
  ["lots_released", definition("UInt32")],
  ["lots_rejected", definition("UInt32")],
  ["last_decided_lot_id", definition("String")],
  ["last_decision_status", definition("String")],
  ["last_decision_code", definition("UInt16")],
  ["last_decision_reason", definition("String")],
  ["last_decision_time", definition("Double")],
  ["last_decision_failed_mask", definition("UInt32")],
]);

/** Extra members of a loading dock stage (`trailer`). */
export const TRAILER_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map([
  /** 1 while a trailer is docked (numeric so a model input can bind it). */
  ["trailer_docked", definition("UInt16")],
  /** 1 while the door is open and cases may leave. */
  ["loading_open", definition("UInt16")],
  ["shipment_seq", definition("UInt32")],
  /** Units waiting in the dock's input buffer: released, under QA review, or rejected and not yet removed. */
  ["units_staged", definition("Double")],
]);

/** Member name of the cases shipped to one destination: `DC-01` becomes `shipped_dc_01`. */
export const shippedMember = (id: string): string =>
  `shipped_${id.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;

/** Extra members of a dock that assigns trailers to destinations. */
export function destinationMembers(ids: readonly string[]): ReadonlyMap<string, MemberDefinition> {
  return new Map([
    ["last_destination", definition("String")],
    ["last_destination_id", definition("UInt16")],
    ...ids.map((id) => [shippedMember(id), definition("UInt32")] as const),
  ]);
}
