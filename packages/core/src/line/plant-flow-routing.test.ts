import { expect, test } from "bun:test";
import { flow, flowRig } from "./plant-flow-fixture.ts";

const source = (cycle = 10, emit = 10) => ({
  id: "src",
  mode: "batch",
  stations: ["src1"],
  cycle_s: cycle,
  cycle_cv: 0,
  emit,
  unit: "kg",
});
const batch = (
  id: string,
  stations: string[],
  from: string[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  mode: "batch",
  stations,
  from,
  buffer: { capacity: 100 },
  cycle_s: 100,
  cycle_cv: 0,
  take: 10,
  emit: 10,
  unit: "kg",
  ...extra,
});

test("two stations on one buffer both work", () => {
  const rig = flowRig([flow([source(), batch("work", ["w1", "w2"], ["src"])])]);
  rig.runTo(35);
  expect(rig.value("w1", "state_label")).toBe("running");
  expect(rig.value("w2", "state_label")).toBe("running");
  expect(rig.value("w1", "lot_id")).not.toBe("");
  expect(rig.value("w2", "lot_id")).not.toBe(rig.value("w1", "lot_id"));
  rig.runTo(2000, 10);
  const a = Number(rig.value("w1", "good_count"));
  const b = Number(rig.value("w2", "good_count"));
  expect(a).toBeGreaterThanOrEqual(180);
  expect(b).toBeGreaterThanOrEqual(180);
  expect(a + b).toBeLessThanOrEqual(400);
});

test("the product filter routes lots and the freest admitting buffer wins", () => {
  const held = (id: string, capacity: number, products: string[]) =>
    batch(id, [`${id}s`], ["src"], { products, buffer: { capacity } });
  const rig = flowRig([
    flow([source(), held("a1", 30, ["A"]), held("a2", 20, ["A"]), held("b1", 30, ["B"])], {
      schedule: [
        { product: "A", lots: 3 },
        { product: "B", lots: 1 },
      ],
    }),
  ]);
  for (const id of ["a1s", "a2s", "b1s"]) rig.engine.runtime.triggerFault(id, "stop");
  rig.runTo(45, 5);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  const received = (lot: number, stage: string) =>
    lots.find((l) => l.seq === lot)?.stages.get(stage)?.received ?? 0;
  expect(received(1, "a1")).toBe(10);
  expect(received(2, "a1")).toBe(10);
  expect(received(2, "a2")).toBe(0);
  expect(received(3, "a2")).toBe(10);
  expect(received(3, "a1")).toBe(0);
  expect(received(4, "b1")).toBe(10);
  for (const lot of [1, 2, 3]) expect(received(lot, "b1")).toBe(0);
  expect(received(4, "a1") + received(4, "a2")).toBe(0);
});

test("a full downstream buffer blocks the station that holds the output", () => {
  const rig = flowRig([
    flow([source(), batch("slow", ["slow1"], ["src"], { buffer: { capacity: 10 }, cycle_s: 1e6 })]),
  ]);
  rig.runTo(60, 5);
  expect(rig.value("src1", "state_label")).toBe("blocked");
  expect(rig.value("src1", "stop_reason")).toBe("blocked");
  const made = rig.engine.runtime.lines.flowLots("plant").map((l) => l.stages.get("src")?.made);
  expect(made).toEqual([10, 10, 0]);
  rig.runTo(500, 50);
  expect(rig.value("src1", "state_label")).toBe("blocked");
  expect(rig.value("slow1", "state_label")).toBe("running");
  expect(rig.engine.runtime.lines.flowLots("plant")).toHaveLength(3);
});

test("a run that waits longer than the buffer expiry is scrapped in output units", () => {
  const rig = flowRig([
    flow([
      source(),
      batch("gel", ["gel1"], ["src"], {
        buffer: { capacity: 100, expiry_s: 50 },
        emit: 20,
        cycle_s: 5,
      }),
    ]),
  ]);
  rig.engine.runtime.triggerFault("gel1", "stop");
  rig.runTo(40, 1);
  expect(rig.value("gel1", "scrap_count")).toBe(0);
  rig.runTo(61, 1);
  expect(rig.value("gel1", "scrap_count")).toBe(20);
  const first = rig.engine.runtime.lines.flowLots("plant")[0]?.stages.get("gel");
  expect(first?.expired).toBe(10);
  expect(first?.scrapExpired).toBe(20);
  expect(first?.received).toBe(first ? first.expired + first.buffered + first.taken : -1);
});

function lab(failRate: number) {
  return flow([
    source(),
    batch("mid", ["mid1"], ["src"], { cycle_s: 5 }),
    batch("lab", ["lab1"], ["mid"], {
      cycle_s: 5,
      release: { after_stage: "mid", tests: 6, fail_rate: failRate, review_s: 100 },
    }),
    batch("ship", ["ship1"], ["lab"], { cycle_s: 5 }),
  ]);
}

test("a rejected lot never reaches downstream; qa members report pending then rejected", () => {
  const rig = flowRig([lab(1)]);
  rig.runTo(11, 1);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(20, 1);
  expect(rig.value("lab1", "state_label")).toBe("starved");
  expect(rig.value("lab1", "stop_reason")).toBe("qa_hold");
  expect(rig.value("lab1", "qa_lot_id")).toBe("AL-000001");
  expect(rig.value("lab1", "qa_status")).toBe("pending");
  expect(rig.value("lab1", "qa_status_code")).toBe(1);
  expect(rig.value("lab1", "lab_tests_total")).toBe(6);
  expect(rig.value("lab1", "lab_tests_passed")).toBe(0);
  rig.engine.runtime.triggerFault("lab1", "stop");
  rig.runTo(114, 1);
  expect(rig.value("lab1", "qa_status")).toBe("pending");
  rig.runTo(120, 1);
  expect(rig.value("lab1", "qa_status")).toBe("rejected");
  expect(rig.value("lab1", "qa_status_code")).toBe(3);
  expect(rig.value("lab1", "lab_tests_passed")).toBe(0);
  expect(rig.value("lab1", "lots_rejected")).toBe(1);
  expect(rig.value("lab1", "lots_released")).toBe(0);
  rig.engine.runtime.clearFault("lab1", "stop");
  rig.runTo(122, 1);
  expect(rig.value("lab1", "qa_lot_id")).toBe("");
  expect(rig.value("lab1", "qa_status")).toBe("none");
  expect(rig.value("lab1", "qa_status_code")).toBe(0);
  expect(rig.value("lab1", "lab_tests_total")).toBe(0);
  expect(rig.value("lab1", "lots_rejected")).toBe(1);
  rig.runTo(400, 5);
  expect(rig.value("lab1", "good_count")).toBe(0);
  expect(rig.value("ship1", "good_count")).toBe(0);
  const lot = rig.engine.runtime.lines.flowLots("plant")[0];
  expect(lot?.stages.get("lab")?.rejected).toBe(10);
  expect(lot?.stages.get("ship")?.received).toBe(0);
});

test("a released lot passes after the review time", () => {
  const rig = flowRig([lab(0)]);
  rig.runTo(11, 1);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.engine.runtime.triggerFault("lab1", "stop");
  rig.runTo(114, 1);
  expect(rig.value("lab1", "good_count")).toBe(0);
  rig.runTo(116, 1);
  expect(rig.value("lab1", "qa_status")).toBe("released");
  expect(rig.value("lab1", "lab_tests_passed")).toBe(6);
  expect(rig.value("lab1", "lots_released")).toBe(1);
  rig.engine.runtime.clearFault("lab1", "stop");
  rig.runTo(200, 1);
  expect(rig.value("ship1", "good_count")).toBe(10);
});

test("lab draws are seeded: rejected lots never ship, released lots all do", () => {
  const rig = flowRig([lab(0.1)]);
  rig.runTo(20_000, 20);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(21_000, 20);
  const lots = rig.engine.runtime.lines.flowLots("plant").filter((l) => !l.busy);
  const rejected = lots.filter((l) => l.qa.get("lab") === "rejected");
  const released = lots.filter((l) => l.qa.get("lab") === "released");
  expect(rejected.length).toBeGreaterThan(20);
  expect(released.length).toBeGreaterThan(20);
  for (const lot of rejected) expect(lot.stages.get("ship")?.received).toBe(0);
  for (const lot of released) expect(lot.stages.get("ship")?.received).toBe(10);
  const again = flowRig([lab(0.1)]);
  again.runTo(20_000, 20);
  again.engine.runtime.triggerFault("src1", "stop");
  again.runTo(21_000, 20);
  expect(again.engine.runtime.lines.flowLots("plant").map((l) => l.qa.get("lab"))).toEqual(
    rig.engine.runtime.lines.flowLots("plant").map((l) => l.qa.get("lab")),
  );
});

test("seeded stock never triggers sanitation at boot", () => {
  const rig = flowRig([
    flow(
      [
        source(100),
        batch("mid", ["mid1"], ["src"], {
          cycle_s: 50,
          buffer: { capacity: 100, seed: { lots: 2, units_per_lot: 10 } },
        }),
      ],
      {
        schedule: [
          { product: "A", lots: 2, clean_min: 5 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  rig.runTo(30, 1);
  expect(rig.value("mid1", "state_label")).toBe("running");
  expect(rig.value("src1", "lot_id")).toBe("AL-000003");
});

test("lots seeded into a releasing stage's buffer are released at boot and ship before any new lot is tested", () => {
  const rig = flowRig([
    flow([
      source(),
      batch("mid", ["mid1"], ["src"], { cycle_s: 5 }),
      batch("lab", ["lab1"], ["mid"], {
        cycle_s: 5,
        buffer: { capacity: 100, seed: { lots: 2, units_per_lot: 10 } },
        release: { after_stage: "mid", tests: 6, fail_rate: 1, review_s: 100 },
      }),
      batch("ship", ["ship1"], ["lab"], { cycle_s: 5 }),
    ]),
  ]);
  rig.runTo(1, 1);
  expect(rig.value("lab1", "qa_lot_id")).toBe("AL-000002");
  expect(rig.value("lab1", "qa_status")).toBe("released");
  expect(rig.value("lab1", "lab_tests_passed")).toBe(6);
  rig.runTo(50, 1);
  expect(rig.value("ship1", "good_count")).toBe(20);
  expect(rig.value("lab1", "lots_rejected")).toBe(0);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  expect(lots.slice(0, 2).map((l) => l.qa.get("lab"))).toEqual(["released", "released"]);
  expect(lots.find((l) => l.seq === 3)?.qa.get("lab")).toBe("pending");
});
