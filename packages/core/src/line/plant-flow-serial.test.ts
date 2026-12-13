import { expect, test } from "bun:test";
import type { MiravoEvents } from "../event-bus.ts";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const station = (id: string, from: string) =>
  batchStage(id, [id], [from], { take: 1, emit: 1, cycle_s: 1, buffer: { capacity: 1 } });
const source = sourceStage(1, 1);
const pack = station("pack", "src");
const serials = { pieces_per_lot: 2 };
const schedule = [
  { product: "A", lots: 2, clean_min: 1 },
  { product: "B", lots: 1, clean_min: 1 },
];

test("serial lots count single cycles and only the source changes over while WIP drains", () => {
  const rig = flowRig([flow([source, pack], { serials, schedule })]);
  const { value } = rig;
  rig.runTo(1);
  expect(value("src1", "serial_seq")).toBe(2);
  expect(value("src1", "lot_count")).toBe(1);
  expect(value("src1", "last_lot_id")).toBe("");
  expect(value("pack", "serial_seq")).toBe(1);
  rig.runTo(4);
  expect(value("src1", "serial_id")).toBe("");
  expect(value("src1", "last_lot_id")).toBe("AL-000002");
  expect(value("src1", "last_lot_count")).toBe(2);
  expect(value("src1", "stop_reason")).toBe("changeover");
  expect(value("pack", "serial_seq")).toBe(4);
  rig.runTo(66);
  expect(value("src1", "ideal_cycle_time")).toBe(1);
  expect(value("src1", "actual_cycle_time")).toBe(1);
  expect(value("src1", "scheduled_time_s")).toBe(66);
  expect(value("src1", "time_down_planned_s")).toBe(60);
  expect(value("src1", "time_running_s")).toBe(6);
  expect(value("pack", "time_down_planned_s")).toBe(0);
  expect(value("pack", "good_count")).toBe(5);
  expect(value("pack", "last_serial_product_code")).toBe("B");
  expect(value("pack", "last_serial_lot_id")).toBe("BE-000003");
  expect(value("pack", "last_serial_seq")).toBe(5);
  expect(value("pack", "serial_seq")).toBe(6);
});

test("the completion stream preserves every packed trace in a single long step beyond lot retention", () => {
  const rig = flowRig([
    flow([source, station("mark", "src"), station("pack", "mark")], { serials }),
  ]);
  const packed: MiravoEvents["flow:serial"][] = [];
  rig.engine.bus.on("flow:serial", (event) => {
    if (event.station === "pack") packed.push(event);
  });
  const first = String(rig.value("src1", "serial_id"));
  rig.runTo(1202, 1202);
  expect(rig.value("pack", "good_count")).toBe(1200);
  expect(packed).toHaveLength(1200);
  expect(new Set(packed.map((p) => p.serialId)).size).toBe(1200);
  expect(packed[0]?.serialId).toBe(first);
  for (const [i, p] of packed.entries()) {
    expect(p.serialSeq).toBe(i + 1);
    expect(p.lotSeq).toBe(Math.floor(i / 2) + 1);
    expect(p.history).toEqual(
      ["src1", "mark", "pack"].map((station, j) => ({
        station,
        started: i + j,
        finished: i + j + 1,
        handedOff: i + j + 1,
        disposition: "good",
      })),
    );
  }
  const state = rig.engine.getState().assets.find((a) => a.id === "pack")?.production;
  expect(state?.["last_serial_id"]).toBe(packed.at(-1)?.serialId);
  expect(state?.["last_serial_history"]).toBe(JSON.stringify(packed.at(-1)?.history));
  expect(state?.["last_serial_lot_seq"]).toBe(600);
  expect(state?.["lot_seq"]).toBe(601);
  expect(rig.engine.runtime.lines.flowLots("plant").length).toBeLessThan(600);
  rig.engine.runtime.lines.reset();
  expect(rig.value("src1", "serial_seq")).toBe(1);
  expect(rig.value("src1", "serial_id")).not.toBe(first);
  expect(rig.value("pack", "last_serial_seq")).toBe(0);
  expect(rig.value("pack", "last_serial_history")).toBe("[]");
  rig.runTo(1205);
  expect(packed.at(-1)?.runId).not.toBe(packed[0]?.runId);
  expect(packed.at(-1)?.serialSeq).toBe(1);
});

test("a blocked handoff keeps its original finish time and distinct FIFO identity across a fault", () => {
  const rig = flowRig([
    flow([source, { ...pack, buffer: { capacity: 2 } }], { serials: { pieces_per_lot: 3 } }),
  ]);
  rig.engine.runtime.triggerFault("pack", "stop");
  rig.runTo(10);
  expect(rig.value("src1", "state_label")).toBe("blocked");
  expect(rig.value("src1", "last_serial_seq")).toBe(2);
  expect(rig.value("src1", "serial_seq")).toBe(3);
  rig.engine.runtime.clearFault("pack", "stop");
  rig.runTo(10.5);
  expect(rig.value("pack", "serial_seq")).toBe(1);
  rig.engine.runtime.triggerFault("pack", "stop");
  rig.runTo(12.5);
  expect(rig.value("pack", "cycle_progress")).toBe(0.5);
  rig.engine.runtime.clearFault("pack", "stop");
  rig.runTo(14);
  expect(rig.value("pack", "good_count")).toBe(2);
  expect(rig.value("pack", "last_serial_seq")).toBe(2);
  rig.runTo(15);
  expect(rig.value("pack", "last_serial_seq")).toBe(3);
  expect(JSON.parse(String(rig.value("pack", "last_serial_history")))).toEqual([
    { station: "src1", started: 2, finished: 3, handedOff: 10, disposition: "good" },
    { station: "pack", started: 14, finished: 15, handedOff: 15, disposition: "good" },
  ]);
});

test("all-scrap lots close only after their last attempt and still owe a changeover", () => {
  const rig = flowRig([flow([{ ...source, scrap_rate: 1 }, pack], { serials, schedule })]);
  rig.runTo(1);
  expect(rig.value("src1", "last_lot_id")).toBe("");
  rig.runTo(4);
  expect(rig.value("src1", "scrap_count")).toBe(4);
  expect(rig.value("src1", "last_lot_count")).toBe(0);
  expect(rig.value("src1", "last_lot_id")).toBe("AL-000002");
  expect(rig.value("src1", "stop_reason")).toBe("changeover");
  expect(rig.value("src1", "last_serial_id")).toBe("");
  expect(rig.value("pack", "good_count")).toBe(0);
  rig.runTo(64);
  expect(rig.value("src1", "serial_seq")).toBe(5);
  expect(rig.value("src1", "product_id")).toBe(2);
});

test("marking rejects never reach packing or replace the last accepted serial", () => {
  const rig = flowRig([
    flow([source, { ...station("mark", "src"), scrap_rate: 0.5 }, station("pack", "mark")], {
      serials,
    }),
  ]);
  const accepted: number[] = [];
  const rejected: number[] = [];
  const packed: number[] = [];
  rig.engine.bus.on("flow:serial", (e) => {
    if (e.station === "mark") (e.disposition === "good" ? accepted : rejected).push(e.serialSeq);
    if (e.station === "pack") packed.push(e.serialSeq);
  });
  rig.runTo(100, 1, () => {
    expect(rig.value("mark", "last_serial_seq")).toBe(accepted.at(-1) ?? 0);
  });
  expect(rejected.length).toBeGreaterThan(0);
  expect(accepted.length).toBeGreaterThan(0);
  expect(accepted.length + rejected.length).toBe(99);
  expect(packed).toEqual(accepted.filter((seq) => seq <= 98));
});

test("serial publication is local to the tracked flow", () => {
  const rig = flowRig([
    flow([source, pack], { serials }),
    flow([{ ...source, stations: ["other"] }, station("sink", "src")], { name: "bulk" }),
  ]);
  rig.ticks(3);
  expect(rig.value("other", "lot_seq")).toBe(4);
  expect(rig.value("src1", "lot_seq")).toBe(2);
  const defs = (id: string) => rig.engine.runtime.getAssets().get(id)?.memberDefs;
  expect(defs("other")?.has("serial_id")).toBe(false);
  expect(defs("pack")?.get("serial_seq")?.dataType).toBe("UInt32");
  expect(defs("pack")?.get("last_serial_history")?.access).toBe("read");
});

test("serial flows require a single unseeded, lossless path for every piece", () => {
  for (const stages of [
    [source, pack, station("alternate", "src")],
    [source, pack, { ...station("final", "pack"), from: ["pack", "src"] }],
    [source, { ...pack, from: ["src", "src"] }],
    [source, { ...pack, stations: ["one", "two"] }],
    [source, { ...pack, stations: ["src1"] }],
    [source, { ...pack, buffer: { capacity: 1.5 } }],
    [source, { ...pack, buffer: { capacity: 1, seed: { lots: 1, units_per_lot: 1 } } }],
    [source, { ...pack, buffer: { capacity: 1, expiry_s: 10 } }],
    [source, { ...pack, release: { after_stage: "src", tests: 1, fail_rate: 0, review_s: 1 } }],
    [sourceStage(1, 2), pack],
    [source, { ...pack, take: 2 }],
    [source, { ...pack, products: ["B"] }],
    [{ id: "src", mode: "rate", stations: ["src1"], rate_per_min: 1, unit: "kg" }, pack],
  ])
    expect(() => flowRig([flow(stages, { serials })])).toThrow(/serial/i);
});
