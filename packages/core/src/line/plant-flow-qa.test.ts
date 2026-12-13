import { expect, test } from "bun:test";
import { batchStage, flow, flowRig, record, sourceStage } from "./plant-flow-fixture.ts";

function labFlow(failRate: number, seed?: { lots: number; units_per_lot: number }) {
  return flow([
    sourceStage(100, 20),
    batchStage("mid", ["mid1"], ["src"], { cycle_s: 50 }),
    batchStage("lab", ["lab1"], ["mid"], {
      cycle_s: 5,
      ...(seed ? { buffer: { capacity: 100, seed } } : {}),
      release: { after_stage: "mid", tests: 6, fail_rate: failRate, review_s: 100 },
    }),
    batchStage("ship", ["ship1"], ["lab"], { cycle_s: 5 }),
  ]);
}

test("a lot still being made is awaiting completion, then under review, then decided", () => {
  const rig = flowRig([labFlow(1)]);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(1, 1);
  rig.engine.runtime.clearFault("src1", "stop");
  rig.runTo(160, 1);
  expect(rig.value("lab1", "qa_lot_id")).toBe("AL-000001");
  expect(rig.value("lab1", "qa_status")).toBe("awaiting");
  expect(rig.value("lab1", "qa_status_code")).toBe(4);
  rig.runTo(250, 1);
  expect(rig.value("lab1", "qa_status")).toBe("pending");
  expect(rig.value("lab1", "qa_status_code")).toBe(1);
  expect(rig.value("lab1", "last_decided_lot_id")).toBe("");
  expect(rig.value("lab1", "last_decision_status")).toBe("none");
  rig.runTo(310, 1);
  expect(rig.value("lab1", "lots_rejected")).toBe(1);
});

test("QA releases a lot when the final output expires while its rate source is stopped", () => {
  const rig = flowRig([
    flow([
      { id: "src", mode: "rate", stations: ["src1"], rate_per_min: 60, emit: 3, unit: "kg" },
      batchStage("coat", ["coat1"], ["src"], {
        buffer: { capacity: 1, expiry_s: 5 },
        take: 1,
        emit: 1,
        cycle_s: 10,
      }),
      batchStage("lab", ["lab1"], ["coat"], {
        take: 1,
        emit: 1,
        cycle_s: 5,
        release: { after_stage: "coat", tests: 1, fail_rate: 0, review_s: 10 },
      }),
    ]),
  ]);
  rig.runTo(3, 1);
  expect(rig.value("src1", "state_label")).toBe("blocked");
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(7, 1);
  expect(rig.value("coat1", "scrap_count")).toBe(1);
  rig.runTo(12, 1);
  expect(rig.value("coat1", "scrap_count")).toBe(2);
  expect(rig.value("lab1", "qa_lot_id")).toBe("AL-000001");
  expect(rig.value("lab1", "qa_status")).toBe("pending");
  rig.runTo(30, 1);
  expect(rig.value("src1", "state_label")).toBe("down_unplanned");
  expect(rig.value("lab1", "last_decided_lot_id")).toBe("AL-000001");
  expect(rig.value("lab1", "last_decision_status")).toBe("released");
  expect(rig.value("lab1", "good_count")).toBe(1);
});

test("the last decision stays readable after the rejected lot is purged", () => {
  const rig = flowRig([labFlow(1)]);
  rig.runTo(101, 1);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(320, 1);
  expect(rig.value("lab1", "qa_lot_id")).toBe("");
  expect(rig.value("lab1", "last_decided_lot_id")).toBe("AL-000001");
  expect(rig.value("lab1", "last_decision_status")).toBe("rejected");
  expect(rig.value("lab1", "last_decision_code")).toBe(3);
  expect(rig.value("lab1", "last_decision_reason")).toBe("test_failed");
  expect(rig.value("lab1", "last_decision_failed_mask")).toBe(63);
  expect(Number(rig.value("lab1", "last_decision_time"))).toBeCloseTo(300, 6);
});

test("a decided lot behind released stock is visible although the queue head is another lot", () => {
  const rig = flowRig([labFlow(1, { lots: 2, units_per_lot: 10 })]);
  rig.engine.runtime.triggerFault("lab1", "stop");
  rig.runTo(101, 1);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(400, 5);
  expect(rig.value("lab1", "qa_lot_id")).toBe("AL-000002");
  expect(rig.value("lab1", "qa_status")).toBe("released");
  expect(rig.value("lab1", "last_decided_lot_id")).toBe("AL-000003");
  expect(rig.value("lab1", "last_decision_status")).toBe("rejected");
  expect(rig.value("lab1", "last_decision_failed_mask")).toBe(63);
  expect(rig.value("lab1", "lots_rejected")).toBe(1);
});

test("a released lot publishes status released and an empty failure mask", () => {
  const rig = flowRig([labFlow(0)]);
  rig.runTo(320, 1);
  expect(rig.value("lab1", "last_decision_status")).toBe("released");
  expect(rig.value("lab1", "last_decision_code")).toBe(2);
  expect(rig.value("lab1", "last_decision_reason")).toBe("passed");
  expect(rig.value("lab1", "last_decision_failed_mask")).toBe(0);
});

test("the failure mask names the failed tests: a lot is rejected exactly when a bit is set", () => {
  const rig = flowRig([labFlow(0.4)]);
  const decisions = new Map<string, { status: string; mask: number }>();
  record(rig, 40_000, 10, () => {
    const id = String(rig.value("lab1", "last_decided_lot_id"));
    if (id)
      decisions.set(id, {
        status: String(rig.value("lab1", "last_decision_status")),
        mask: Number(rig.value("lab1", "last_decision_failed_mask")),
      });
  });
  const all = [...decisions.values()];
  expect(all.length).toBeGreaterThan(50);
  for (const d of all) {
    expect(d.mask).toBeGreaterThanOrEqual(0);
    expect(d.mask).toBeLessThan(64);
    expect(d.status).toBe(d.mask > 0 ? "rejected" : "released");
  }
  expect(all.some((d) => d.mask > 0 && d.mask < 63)).toBe(true);
  expect(all.filter((d) => d.status === "rejected").length).toBe(
    Number(rig.value("lab1", "lots_rejected")),
  );
});

test("a one-chunk release buffer never deadlocks interleaved lots: both are decided and ship once, after release", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100, 30),
        batchStage("slow", ["slow1"], ["src"], { products: ["A"], cycle_s: 100 }),
        batchStage("fast", ["fast1"], ["src"], { products: ["B"], cycle_s: 20 }),
        batchStage("pack", ["pack1"], ["slow", "fast"], { cycle_s: 5 }),
        batchStage("dock", ["dock1"], ["pack"], {
          cycle_s: 5,
          buffer: { capacity: 10 },
          release: { after_stage: "pack", tests: 1, fail_rate: 0, review_s: 50 },
        }),
      ],
      {
        schedule: [
          { product: "A", lots: 1 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  const decisions = new Map<string, number>();
  const shippedAt = new Map<number, number>();
  record(rig, 205, 1, () => undefined);
  rig.engine.runtime.triggerFault("src1", "stop");
  record(rig, 1500, 1, () => {
    const id = String(rig.value("dock1", "last_decided_lot_id"));
    if (id && !decisions.has(id)) decisions.set(id, rig.now());
    const good = Number(rig.value("dock1", "good_count"));
    for (const mark of [1, 31])
      if (good >= mark && !shippedAt.has(mark)) shippedAt.set(mark, rig.now());
  });
  expect([...decisions.keys()].sort()).toEqual(["AL-000001", "BE-000002"]);
  expect(Number(rig.value("dock1", "good_count"))).toBe(60);
  expect(rig.value("dock1", "lots_released")).toBe(2);
  expect(shippedAt.get(1)).toBeGreaterThanOrEqual(decisions.get("AL-000001") ?? Infinity);
  expect(shippedAt.get(31)).toBeGreaterThanOrEqual(decisions.get("BE-000002") ?? Infinity);
});
