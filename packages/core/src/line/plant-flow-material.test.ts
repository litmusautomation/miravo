import { expect, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import { batchStage, flow, flowRig, record, sourceStage } from "./plant-flow-fixture.ts";

const lotReport = (rig: ReturnType<typeof flowRig>, seq: number) =>
  rig.engine.runtime.lines.flowLots("plant").find((l) => l.seq === seq);

test("pot life counts from the end of the cycle, not from the arrival in the buffer", () => {
  const rig = flowRig([
    flow([
      sourceStage(100),
      batchStage("coat", ["coat1"], ["src"], { buffer: { capacity: 10, expiry_s: 400 } }),
    ]),
  ]);
  rig.engine.runtime.triggerFault("coat1", "stop");
  rig.runTo(110, 10);
  expect(lotReport(rig, 1)?.stages.get("coat")?.buffered).toBe(10);
  rig.runTo(510, 10);
  expect(rig.value("coat1", "scrap_count")).toBe(10);
  expect(lotReport(rig, 2)?.stages.get("coat")?.buffered).toBe(10);
  rig.runTo(650, 10);
  rig.engine.runtime.clearFault("coat1", "stop");
  rig.runTo(700, 10);
  expect(rig.value("coat1", "scrap_count")).toBe(20);
  const spoiled = lotReport(rig, 2);
  expect(spoiled?.stages.get("coat")?.expired).toBe(10);
  expect(spoiled?.stages.get("coat")?.taken).toBe(0);
  expect(spoiled?.stages.get("src")?.made).toBe(10);
  expect(spoiled?.stages.get("coat")?.received).toBe(10);
  rig.runTo(1000, 10);
  expect(Number(rig.value("coat1", "good_count"))).toBeGreaterThanOrEqual(10);
  expect(rig.value("coat1", "scrap_count")).toBe(20);
});

test("output blocked past the pot life is scrapped once, where it would have arrived", () => {
  const rig = flowRig([
    flow([
      sourceStage(100),
      batchStage("coat", ["coat1"], ["src"], { buffer: { capacity: 10, expiry_s: 150 } }),
    ]),
  ]);
  rig.engine.runtime.triggerFault("coat1", "stop");
  rig.runTo(400, 10);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  const scrapped = lots.reduce((n, l) => n + (l.stages.get("coat")?.scrapExpired ?? 0), 0);
  expect(scrapped).toBe(Number(rig.value("coat1", "scrap_count")));
  for (const lot of lots) {
    const coat = lot.stages.get("coat");
    expect(coat?.received).toBe((coat?.expired ?? 0) + (coat?.buffered ?? 0) + (coat?.taken ?? 0));
    expect(coat?.received).toBe(lot.stages.get("src")?.made);
  }
  expect(lots.some((l) => (l.stages.get("coat")?.expired ?? 0) > 0)).toBe(true);
});

test("a flow with 520 live lots keeps every one of them and dispositions the next lot", () => {
  const rig = flowRig([
    flow([
      sourceStage(60, 1),
      {
        id: "room",
        mode: "hold",
        stations: ["room1"],
        from: ["src"],
        buffer: { capacity: 2000 },
        dwell_s: 36_000,
        capacity: 2000,
        unit: "kg",
        seed: { lots: 520, units_per_lot: 1 },
      },
      batchStage("lab", ["lab1"], ["room"], {
        take: 1,
        emit: 1,
        cycle_s: 5,
        release: { after_stage: "src", tests: 1, fail_rate: 0, review_s: 100 },
      }),
    ]),
  ]);
  rig.runTo(1, 1);
  const seqs = new Set(rig.engine.runtime.lines.flowLots("plant").map((l) => l.seq));
  for (let seq = 1; seq <= 520; seq++) expect(seqs.has(seq)).toBe(true);
  rig.runTo(300, 5);
  expect(lotReport(rig, 521)?.qa.get("lab")).toBe("released");
});

test("a product-specific branch validates when each branch carries only its own product", () => {
  const branch = (id: string, from: string, product: string) =>
    batchStage(id, [`${id}1`], [from], { products: [product], cycle_s: 20 });
  const rig = flowRig([
    flow(
      [
        sourceStage(10),
        branch("procA", "src", "A"),
        branch("procB", "src", "B"),
        branch("packA", "procA", "A"),
        branch("packB", "procB", "B"),
      ],
      {
        schedule: [
          { product: "A", lots: 1 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  rig.runTo(600, 10);
  expect(Number(rig.value("packA1", "good_count"))).toBeGreaterThan(0);
  expect(Number(rig.value("packB1", "good_count"))).toBeGreaterThan(0);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  for (const lot of lots) {
    const other = lot.product === "A" ? "packB" : "packA";
    expect(lot.stages.get(other)?.received).toBe(0);
  }
});

test("a product no later stage admits still fails validation", () => {
  const build = (admits: string) =>
    flowRig([
      flow([
        sourceStage(10),
        batchStage("procA", ["procA1"], ["src"], { products: ["A"] }),
        batchStage("pack", ["pack1"], ["procA"], { products: [admits] }),
      ]),
    ]);
  expect(() => build("B")).toThrow(/no stage after 'procA' accepts product 'A'/);
  expect(() => build("A")).not.toThrow();
});

test("a route around the lab test stage fails validation", () => {
  const build = (lab: string[]) =>
    flowRig([
      flow([
        sourceStage(10),
        batchStage("mid", ["mid1"], ["src"]),
        batchStage("lab", ["lab1"], lab, {
          release: { after_stage: "mid", tests: 1, fail_rate: 0, review_s: 10 },
        }),
      ]),
    ]);
  expect(() => build(["src", "mid"])).toThrow(MiravoError);
  expect(() => build(["src", "mid"])).toThrow(/without passing 'mid'/);
  expect(() => build(["mid"])).not.toThrow();
});

test("lot_count climbs across the cycles of one lot and its total stays readable afterwards", () => {
  const rig = flowRig([
    flow([sourceStage(100, 30), batchStage("pack", ["pack1"], ["src"], { cycle_s: 10, emit: 1 })]),
  ]);
  const rows = record(rig, 260, 1, () => ({
    lot: String(rig.value("pack1", "lot_id")),
    count: Number(rig.value("pack1", "lot_count")),
    last: String(rig.value("pack1", "last_lot_id")),
    lastCount: Number(rig.value("pack1", "last_lot_count")),
  }));
  const during = rows.filter((r) => r.v.lot === "AL-000001").map((r) => r.v.count);
  expect([...new Set(during)]).toEqual([0, 1, 2]);
  expect(during).toEqual([...during].sort((a, b) => a - b));
  const after = rows.find((r) => r.t === 140)?.v;
  expect(after).toEqual({ lot: "", count: 0, last: "AL-000001", lastCount: 3 });
  const second = rows.filter((r) => r.v.lot === "AL-000002");
  expect(second[0]?.v.count).toBe(0);
  expect(second.at(-1)?.v.count).toBe(2);
  expect(second[0]?.v.last).toBe("AL-000001");
  expect(second[0]?.v.lastCount).toBe(3);
});

test("parallel stations count their own cycles of a shared lot", () => {
  const rig = flowRig([
    flow([
      sourceStage(100, 30),
      batchStage("pack", ["pack1", "pack2"], ["src"], { cycle_s: 10, emit: 1 }),
    ]),
  ]);
  rig.runTo(150, 1);
  const a = Number(rig.value("pack1", "last_lot_count"));
  const b = Number(rig.value("pack2", "last_lot_count"));
  expect(a + b).toBe(3);
  expect(a).toBe(Number(rig.value("pack1", "good_count")));
  expect(b).toBe(Number(rig.value("pack2", "good_count")));
  expect(Math.min(a, b)).toBeGreaterThanOrEqual(1);
});

test("interleaved work keeps each lot's own total: a lot resumed after another reads on from where it stopped", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100, 30),
        batchStage("slow", ["slow1"], ["src"], { products: ["A"], cycle_s: 100 }),
        batchStage("fast", ["fast1"], ["src"], { products: ["B"], cycle_s: 20 }),
        batchStage("pack", ["pack1"], ["slow", "fast"], { cycle_s: 5 }),
      ],
      {
        schedule: [
          { product: "A", lots: 1 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  const rows = record(rig, 205, 1, () => undefined);
  expect(rows.length).toBe(205);
  rig.engine.runtime.triggerFault("src1", "stop");
  const seen = record(rig, 600, 1, () => ({
    lot: String(rig.value("pack1", "lot_id")),
    count: Number(rig.value("pack1", "lot_count")),
    last: `${String(rig.value("pack1", "last_lot_id"))}:${Number(rig.value("pack1", "last_lot_count"))}`,
  }));
  const a = seen.filter((r) => r.v.lot === "AL-000001").map((r) => r.v.count);
  expect(a.length).toBeGreaterThan(5);
  expect(a).toEqual([...a].sort((x, y) => x - y));
  expect(Math.max(...a)).toBe(20);
  const closed = [...new Set(seen.map((r) => r.v.last))].filter((l) => !l.startsWith(":"));
  expect(closed).toEqual(["BE-000002:30", "AL-000001:30"]);
});
