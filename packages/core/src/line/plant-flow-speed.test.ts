import { expect, test } from "bun:test";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const speed = { member: "wear", nominal: 100 };

function rateRig(nominal = speed.nominal) {
  const rig = flowRig([
    flow([
      sourceStage(100),
      {
        id: "cut",
        mode: "rate",
        stations: ["cut1"],
        from: ["src"],
        buffer: { capacity: 100_000, seed: { lots: 1, units_per_lot: 10_000 } },
        rate_per_min: 60,
        unit: "patch",
        speed: { ...speed, nominal },
      },
    ]),
  ]);
  rig.engine.runtime.triggerFault("src1", "stop");
  return rig;
}

const good = (rig: ReturnType<typeof flowRig>, id: string) => Number(rig.value(id, "good_count"));

test("a rate station makes product at its speed reading over the nominal, through a mid-lot change", () => {
  const rig = rateRig();
  rig.engine.runtime.setMemberValue("cut1", "wear", 100);
  rig.runTo(600, 10);
  const atNominal = good(rig, "cut1");
  const lot = rig.value("cut1", "lot_id");
  expect(atNominal).toBeGreaterThanOrEqual(599);
  expect(atNominal).toBeLessThanOrEqual(600);
  rig.engine.runtime.setMemberValue("cut1", "wear", 50);
  rig.runTo(1200, 10);
  const atHalf = good(rig, "cut1") - atNominal;
  expect(atHalf).toBeGreaterThanOrEqual(299);
  expect(atHalf).toBeLessThanOrEqual(301);
  expect(rig.value("cut1", "lot_id")).toBe(lot);
  expect(rig.value("cut1", "lot_count")).toBe(good(rig, "cut1"));
});

test("an excessive speed ratio stops production without blocking the tick", () => {
  for (const nominal of [1e-308, 0.01]) {
    const rig = rateRig(nominal);
    rig.engine.runtime.setMemberValue("cut1", "wear", 100);
    rig.runTo(30, 10);
    expect(good(rig, "cut1")).toBe(0);
    expect(rig.value("cut1", "stop_reason")).toBe("overspeed");
  }
});

test("a speed change partway through a batch keeps work already completed", () => {
  const rig = flowRig([
    flow([
      sourceStage(1, 10),
      batchStage("pack", ["pack1"], ["src"], { buffer: { capacity: 1000 }, speed }),
    ]),
  ]);
  rig.engine.runtime.setMemberValue("pack1", "wear", 100);
  rig.runTo(51, 1);
  rig.engine.runtime.setMemberValue("pack1", "wear", 50);
  rig.runTo(150, 1);
  expect(good(rig, "pack1")).toBe(0);
  rig.runTo(151, 1);
  expect(good(rig, "pack1")).toBe(10);
});

test("a batch station's cycle shortens when its speed rises above the nominal", () => {
  const run = (reading: number) => {
    const rig = flowRig([
      flow([
        sourceStage(1, 10),
        batchStage("pack", ["pack1"], ["src"], { buffer: { capacity: 1_000_000 }, speed }),
      ]),
    ]);
    rig.engine.runtime.setMemberValue("pack1", "wear", reading);
    rig.runTo(1000, 10);
    return good(rig, "pack1");
  };
  // 1,000 s after the first 1 s source cycle: nine 100 s cycles at the nominal, nineteen 50 s ones at twice it
  expect(run(100)).toBe(90);
  expect(run(200)).toBe(190);
});

test("a speed reading of zero stops the station with reason zero_speed, and it resumes when the speed returns", () => {
  const rig = rateRig();
  rig.engine.runtime.setMemberValue("cut1", "wear", 0);
  rig.runTo(300, 10);
  expect(good(rig, "cut1")).toBe(0);
  expect(rig.value("cut1", "state_label")).toBe("down_unplanned");
  expect(rig.value("cut1", "stop_reason")).toBe("zero_speed");
  rig.engine.runtime.setMemberValue("cut1", "wear", 100);
  rig.runTo(600, 10);
  expect(good(rig, "cut1")).toBeGreaterThanOrEqual(299);
  expect(rig.value("cut1", "state_label")).toBe("running");
});

test("a speed member that is missing or not numeric is rejected at load", () => {
  for (const member of ["missing", "label"]) {
    const stage = batchStage("pack", ["pack1"], ["src"], { speed: { member, nominal: 1 } });
    expect(() => flowRig([flow([sourceStage(), stage])])).toThrow(/readable numeric member/);
  }
});
