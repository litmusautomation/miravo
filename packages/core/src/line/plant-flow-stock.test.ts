import { expect, test } from "bun:test";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const serials = { pieces_per_lot: 2 };
const source = sourceStage(1, 1, { stock: { transfer_s: 5 } });
const pack = batchStage("pack", ["pack"], ["src"], { cycle_s: 1, take: 1, emit: 1 });

test("each serial start reserves one blank, including scrap, and waits for the next delivery", () => {
  const rig = flowRig([flow([{ ...source, scrap_rate: 1 }, pack], { serials })]);
  const read = (key: string) => rig.value("src1", key);
  expect(read("stock_remaining")).toBe(1);
  expect(read("stock_received")).toBe(2);
  expect(read("stock_consumed")).toBe(1);
  rig.runTo(2);
  expect(read("state_label")).toBe("starved");
  expect(read("stock_remaining")).toBe(0);
  expect(read("scrap_count")).toBe(2);
  expect(read("serial_seq")).toBe(0);
  rig.runTo(5);
  expect(read("stock_received")).toBe(2);
  rig.runTo(6);
  expect(read("serial_seq")).toBe(3);
  expect(read("time_starved_s")).toBe(4);
  expect(read("stock_received")).toBe(4);
  rig.runTo(60, 1, () => {
    const remaining = Number(read("stock_remaining"));
    const consumed = Number(read("stock_consumed"));
    expect(remaining).toBeGreaterThanOrEqual(0);
    expect(read("stock_received")).toBe(remaining + consumed);
    expect(consumed).toBe(Number(read("scrap_count")) + Number(read("serial_seq") !== 0));
  });
  expect(read("serial_seq")).toBe(21);
  rig.runTo(90, 30);
  expect(read("serial_seq")).toBe(31);
  const assets = rig.engine.getState().assets;
  expect(assets.find((a) => a.id === "src1")?.production?.["stock_received"]).toBe(32);
  expect(assets.find((a) => a.id === "pack")?.production).not.toHaveProperty("stock_received");
});

test("a delivery during changeover waits for both setup and the break before reservation", () => {
  const schedule = [
    { product: "A", lots: 1, clean_min: 1 },
    { product: "B", lots: 1 },
  ];
  const rig = flowRig([flow([source, pack], { serials, schedule })], {
    shifts: {
      start: "mon 06:00",
      timezone_offset_h: 0,
      pattern: [
        { days: ["mon"], start: "06:00", end: "07:00", breaks: [{ start: "06:01", minutes: 1 }] },
      ],
      changeovers: [],
    },
  });
  rig.runTo(6);
  expect(rig.value("src1", "stop_reason")).toBe("changeover");
  expect(rig.value("src1", "stock_remaining")).toBe(2);
  rig.runTo(119);
  expect(rig.value("src1", "stop_reason")).toBe("break");
  expect(rig.value("src1", "stock_consumed")).toBe(2);
  expect(rig.value("pack", "good_count")).toBe(2);
  rig.runTo(120);
  expect(rig.value("src1", "time_starved_s")).toBe(0);
  expect(rig.value("src1", "product_code")).toBe("B");
  expect(rig.value("src1", "stock_consumed")).toBe(3);
});

test("only serial sources accept a stock transfer", () => {
  expect(() => flowRig([flow([source, pack])])).toThrow(/serial source/i);
  expect(() =>
    flowRig([flow([source, { ...pack, stock: { transfer_s: 5 } }], { serials })]),
  ).toThrow(/serial source/i);
  expect(() =>
    flowRig([flow([sourceStage(1, 1, { stock: { transfer_s: 0 } }), pack], { serials })]),
  ).toThrow(/transfer_s/);
});
