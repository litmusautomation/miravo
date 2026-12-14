import { expect, test } from "bun:test";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const room = (extra: Record<string, unknown> = {}) => ({
  id: "room",
  mode: "hold",
  stations: ["room1"],
  from: ["src"],
  buffer: { capacity: 1000 },
  dwell_s: 3600,
  capacity: 1000,
  unit: "kg",
  control: { faults: ["slow"], max_excursion_s: 1800 },
  ...extra,
});

function curing() {
  return flowRig([
    flow([
      sourceStage(100),
      room(),
      batchStage("pack", ["pack1"], ["room"], {
        cycle_s: 5,
        release: { after_stage: "room", tests: 1, fail_rate: 0, review_s: 10 },
      }),
    ]),
  ]);
}

test("cure time stops while the room is out of control; wall-clock age keeps running", () => {
  const rig = curing();
  rig.runTo(3000, 10);
  expect(rig.value("room1", "cure_in_control")).toBe(true);
  rig.engine.runtime.triggerFault("room1", "slow");
  rig.runTo(3500, 10);
  expect(rig.value("room1", "cure_in_control")).toBe(false);
  expect(Number(rig.value("room1", "cure_excursion_s"))).toBeCloseTo(500, 6);
  rig.runTo(3800, 10);
  rig.engine.runtime.clearFault("room1", "slow");
  rig.runTo(3810, 10);
  expect(rig.value("room1", "cure_in_control")).toBe(true);
  expect(rig.value("room1", "cure_excursion_s")).toBe(0);
  rig.runTo(4490, 10);
  expect(rig.value("room1", "lot_id")).toBe("AL-000001");
  expect(Number(rig.value("room1", "oldest_lot_age_h")) * 3600).toBeCloseTo(4390, 3);
  expect(Number(rig.value("room1", "oldest_lot_cured_h")) * 3600).toBeCloseTo(3590, 3);
  rig.runTo(4510, 10);
  expect(rig.value("room1", "lot_id")).not.toBe("AL-000001");
  expect(rig.value("room1", "lots_flagged")).toBe(0);
  rig.runTo(4700, 10);
  const first = rig.engine.runtime.lines.flowLots("plant").find((l) => l.seq === 1);
  expect(first?.qa.get("pack")).toBe("released");
});

test("a lot that sees more than 30 minutes out of control is flagged and QA rejects it", () => {
  const rig = curing();
  rig.runTo(3000, 10);
  rig.engine.runtime.triggerFault("room1", "slow");
  rig.runTo(5000, 10);
  expect(Number(rig.value("room1", "lots_flagged"))).toBeGreaterThan(20);
  rig.engine.runtime.clearFault("room1", "slow");
  rig.runTo(5750, 10);
  expect(rig.value("pack1", "last_decided_lot_id")).toBe("AL-000001");
  expect(rig.value("pack1", "last_decision_status")).toBe("rejected");
  expect(rig.value("pack1", "last_decision_reason")).toBe("cure_excursion");
  expect(rig.value("pack1", "last_decision_failed_mask")).toBe(0);
  expect(rig.value("pack1", "lots_rejected")).toBeGreaterThanOrEqual(1);
  expect(rig.value("pack1", "good_count")).toBe(0);
  rig.runTo(14_000, 10);
  expect(Number(rig.value("pack1", "good_count"))).toBeGreaterThan(0);
});

test("a room alarm marks the room out of control the same way a control fault does", () => {
  const rig = flowRig([
    flow([
      sourceStage(100),
      room({ control: { member: "alarm", max_excursion_s: 600 } }),
      batchStage("pack", ["pack1"], ["room"], {
        cycle_s: 5,
        release: { after_stage: "room", tests: 1, fail_rate: 0, review_s: 10 },
      }),
    ]),
  ]);
  rig.runTo(1000, 10);
  expect(rig.value("room1", "cure_in_control")).toBe(true);
  rig.engine.runtime.setMemberValue("room1", "alarm", true);
  rig.runTo(1400, 10);
  expect(rig.value("room1", "cure_in_control")).toBe(false);
  expect(rig.value("room1", "lots_flagged")).toBe(0);
  rig.runTo(1700, 10);
  expect(Number(rig.value("room1", "lots_flagged"))).toBeGreaterThan(0);
  rig.engine.runtime.setMemberValue("room1", "alarm", false);
  rig.runTo(1710, 10);
  expect(rig.value("room1", "cure_in_control")).toBe(true);
});

for (const [member, value, quality] of [
  ["alarm", false, "bad"],
  ["wear", -Infinity, "good"],
] as const) {
  test(`an unreadable control member (${member}) suspends qualifying cure time`, () => {
    const rig = flowRig([flow([sourceStage(10), room({ control: { member } })])]);
    rig.runTo(20);
    expect(rig.value("room1", "cure_in_control")).toBe(true);
    const roomAsset = rig.engine.runtime.getAssets().get("room1");
    roomAsset?.members.set(member, { value, quality, timestamp: 20 });
    rig.runTo(30);
    expect(rig.value("room1", "cure_in_control")).toBe(false);
    expect(rig.value("room1", "cure_excursion_s")).toBe(10);
  });
}

test("a stopped room is out of control, and a room without control never loses cure time", () => {
  const rig = curing();
  rig.runTo(1000, 10);
  rig.engine.runtime.triggerFault("room1", "stop");
  rig.runTo(1500, 10);
  expect(rig.value("room1", "cure_in_control")).toBe(false);
  expect(Number(rig.value("room1", "cure_excursion_s"))).toBeGreaterThan(0);
  const plain = flowRig([flow([sourceStage(100), room({ control: undefined })])]);
  plain.engine.runtime.triggerFault("room1", "slow");
  plain.runTo(1500, 10);
  expect(plain.value("room1", "cure_in_control")).toBe(true);
  expect(plain.value("room1", "cure_excursion_s")).toBe(0);
});

test("a room blocked by a full downstream keeps conditioning: it only stops for a fault or a manual stop", () => {
  const rig = flowRig([
    flow([
      sourceStage(10),
      room({ dwell_s: 50, control: undefined }),
      batchStage("pack", ["pack1"], ["room"], { buffer: { capacity: 10 } }),
    ]),
  ]);
  rig.engine.runtime.triggerFault("pack1", "stop");
  rig.runTo(300, 10);
  expect(rig.value("room1", "state_label")).toBe("blocked");
  expect(rig.value("room1", "run_command")).toBe(true);
  rig.engine.runtime.triggerFault("room1", "stop");
  rig.runTo(320, 10);
  expect(rig.value("room1", "run_command")).toBe(false);
});

test("a lot is decided once: its status never changes after its decision, and the counters never fall", () => {
  const rig = curing();
  const decided = new Map<string, string>();
  let released = 0;
  let rejected = 0;
  rig.runTo(3000, 10);
  rig.engine.runtime.triggerFault("room1", "slow");
  rig.runTo(5000, 10);
  rig.engine.runtime.clearFault("room1", "slow");
  rig.runTo(14_000, 10, () => {
    for (const lot of rig.engine.runtime.lines.flowLots("plant")) {
      const status = lot.qa.get("pack") ?? "none";
      if (status === "released" || status === "rejected") {
        expect(decided.get(lot.lot) ?? status).toBe(status);
        decided.set(lot.lot, status);
      }
    }
    const nowReleased = Number(rig.value("pack1", "lots_released"));
    const nowRejected = Number(rig.value("pack1", "lots_rejected"));
    expect(nowReleased).toBeGreaterThanOrEqual(released);
    expect(nowRejected).toBeGreaterThanOrEqual(rejected);
    released = nowReleased;
    rejected = nowRejected;
  });
  expect(rejected).toBeGreaterThan(20);
  expect(released).toBeGreaterThan(0);
  expect(rejected + released).toBe(decided.size);
});
