import { expect, test } from "bun:test";
import type { MiravoEvents } from "../event-bus.ts";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const machining = {
  wear_pct_member: "wear",
  drift_mm_per_pct: 0.001,
  process_sigma_mm: 0,
  recipes: [
    { product: "A", nominal_mm: 20, tolerance_mm: 0.05 },
    { product: "B", nominal_mm: 24, tolerance_mm: 0.03 },
  ],
};
const inspection = { gauge_sigma_mm: 0, recheck_mm: 0.005 };
const cut = sourceStage(1, 1, { machining });
const gauge = batchStage("qa", ["qa"], ["src"], { take: 1, emit: 1, cycle_s: 1, inspection });
const pack = batchStage("pack", ["pack"], ["qa"], { take: 1, emit: 1, cycle_s: 1 });
const serials = { pieces_per_lot: 2 };

function production(sigma = 0) {
  const stages = [cut, { ...gauge, inspection: { ...inspection, gauge_sigma_mm: sigma } }, pack];
  const schedule = [
    { product: "A", lots: 1 },
    { product: "B", lots: 1 },
  ];
  const rig = flowRig([flow(stages, { serials, schedule })]);
  const events: MiravoEvents["flow:serial"][] = [];
  rig.engine.bus.on("flow:serial", (event) => events.push(event));
  return {
    ...rig,
    events,
    wear: (pct: number) => rig.engine.runtime.setMemberValue("src1", "wear", pct),
  };
}

test("wear at cutting follows the piece past tool replacement; only accepted pieces pack", () => {
  const rig = production();
  rig.runTo(1);
  rig.wear(60);
  rig.runTo(2);
  rig.wear(0);
  rig.runTo(3);
  expect(rig.value("qa", "inspection_serial_seq")).toBe(2);
  expect(rig.value("qa", "inspection_measured_mm")).toBe(20.06);
  expect(rig.value("qa", "inspection_rejected")).toBe(1);
  expect(rig.value("qa", "last_serial_seq")).toBe(1);
  rig.runTo(6);
  const results = rig.events.filter((e) => e.station === "qa");
  expect(results[1]?.history[0]?.machining).toMatchObject({ wearPct: 60, wearMember: "wear" });
  expect(results[1]?.history[1]).toMatchObject({
    disposition: "scrap",
    handedOff: null,
    inspection: {
      unit: "mm",
      lower: 19.95,
      upper: 20.05,
      readings: [{ attempt: 1, measured: 20.06, decision: "reject" }],
    },
  });
  expect(results[2]?.history[1]?.inspection?.readings[0]?.measured).toBe(24);
  expect(rig.events.filter((e) => e.station === "pack").map((e) => e.serialSeq)).toEqual([1, 3, 4]);
});

test("matched lots return to the healthy distribution after replacing the worn tool", () => {
  const rig = production(0.001);
  rig.runTo(40);
  rig.wear(70);
  rig.runTo(80);
  rig.wear(0);
  rig.runTo(121);
  const results = rig.events.filter((e) => e.station === "qa");
  for (const offset of [0, 40, 80]) {
    const cohort = results.slice(offset, offset + 40);
    expect(cohort.filter((e) => e.disposition === "scrap")).toHaveLength(offset === 40 ? 40 : 0);
    const alpha = cohort.filter((e) => e.productCode === "A");
    expect(alpha).toHaveLength(20);
    const mean =
      alpha.reduce((sum, e) => sum + Number(e.history[1]?.inspection?.readings[0]?.measured), 0) /
      alpha.length;
    expect(mean).toBeCloseTo(offset === 40 ? 20.07 : 20, 2);
  }
});

test("a borderline reject occupies the gauge for one repeat without another input or handoff", () => {
  const rig = production();
  rig.wear(52);
  rig.runTo(2);
  expect(rig.value("qa", "serial_seq")).toBe(1);
  expect(rig.value("qa", "scrap_count")).toBe(0);
  rig.runTo(3);
  const results = rig.events.filter((e) => e.station === "qa");
  expect(results).toHaveLength(1);
  expect(results[0]?.serialId).toBe(rig.events[0]?.serialId);
  expect(results[0]?.history[1]?.inspection?.readings).toEqual([
    { attempt: 1, time: 2, measured: 20.052, decision: "recheck" },
    { attempt: 2, time: 3, measured: 20.052, decision: "reject" },
  ]);
  expect(rig.value("qa", "scrap_count")).toBe(1);
  expect(rig.value("qa", "serial_seq")).toBe(2);
  expect(rig.value("pack", "serial_seq")).toBe(0);
});

test("audit can discover a shipped escape without changing or exposing inspection evidence", () => {
  const rig = production(0.004);
  rig.wear(51);
  rig.runTo(100);
  const shipped = rig.events.find((e) => e.station === "pack" && e.productCode === "A");
  expect(shipped?.trueDimensionMm).toBe(20.051);
  const inspection = shipped?.history[1]?.inspection;
  expect(inspection?.readings.at(-1)?.measured).toBeLessThanOrEqual(20.05);
  expect(inspection?.readings.at(-1)?.decision).toBe("accept");
  expect(JSON.stringify(shipped)).not.toContain("trueDimensionMm");
  expect(String(rig.value("pack", "last_serial_history"))).not.toContain("trueDimensionMm");
});

test("inspection rejects untracked, reversed, incomplete or unreadable machining inputs", () => {
  expect(() => flowRig([flow([cut, gauge])])).toThrow(/serials/);
  expect(() =>
    flowRig([
      flow([sourceStage(1, 1, { inspection }), { ...pack, from: ["src"], machining }], { serials }),
    ]),
  ).toThrow(/upstream/);
  for (const [override, message] of [
    [{ recipes: machining.recipes.slice(0, 1) }, /one recipe per product/],
    [{ wear_pct_member: "label" }, /numeric member/],
  ] as const) {
    const source = { ...cut, machining: { ...machining, ...override } };
    expect(() => flowRig([flow([source, gauge], { serials })])).toThrow(message);
  }
});
