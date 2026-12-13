import { expect, test } from "bun:test";
import type { MiravoTemplate } from "@miravo/shared";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const serials = { pieces_per_lot: 4 };
const pack = batchStage("pack", ["pack"], ["src"], { cycle_s: 10, take: 1, emit: 1 });
const shifts: NonNullable<MiravoTemplate["shifts"]> = {
  start: "mon 06:00",
  timezone_offset_h: 0,
  pattern: [{ days: ["mon"], start: "06:00", end: "07:00", breaks: [] }],
  changeovers: [{ station: "src1", every_parts: 4, minutes: 1 }],
};

test("a tool change counts scrap and overlaps recipe setup without starting another serial", () => {
  const schedule = [
    { product: "A", lots: 1, clean_min: 0.5 },
    { product: "B", lots: 1, clean_min: 2 },
  ];
  const rig = flowRig(
    [flow([sourceStage(10, 1, { scrap_rate: 1 }), pack], { serials, schedule })],
    { shifts },
  );
  const attempts: number[] = [];
  rig.engine.bus.on("flow:serial", (e) => attempts.push(e.serialSeq));
  rig.runTo(99);
  expect(attempts).toEqual([1, 2, 3, 4]);
  expect(rig.value("src1", "stop_reason")).toBe("changeover");
  expect(rig.value("src1", "serial_seq")).toBe(0);
  rig.runTo(100);
  expect(rig.value("src1", "serial_seq")).toBe(5);
  expect(rig.value("src1", "product_id")).toBe(2);
  rig.runTo(260);
  expect(rig.value("src1", "serial_seq")).toBe(9);
  expect(rig.value("src1", "time_down_planned_s")).toBe(180);
  expect(rig.value("src1", "time_running_s")).toBe(80);
  expect(rig.value("pack", "good_count")).toBe(0);
});

test("bulk batch stop clocks pause through faults and breaks without charging either twice", () => {
  const source = sourceStage(10, 1, { minor_stops: { rate_per_hour: 360, mean_s: 4 } });
  const stages = [flow([source, pack])];
  const control = flowRig(stages);
  const paused = flowRig(stages, {
    shifts: {
      ...shifts,
      changeovers: [],
      pattern: [
        { days: ["mon"], start: "06:00", end: "07:00", breaks: [{ start: "06:01", minutes: 1 }] },
      ],
    },
  });
  const read = (name: string) => Number(paused.value("src1", name));
  paused.engine.runtime.triggerFault("src1", "stop");
  paused.runTo(90);
  expect(paused.value("src1", "stop_reason")).toBe("break");
  paused.engine.runtime.clearFault("src1", "stop");
  paused.runTo(120);
  expect(read("time_running_s")).toBe(0);
  expect(read("time_down_unplanned_s")).toBe(60);
  expect(read("time_down_planned_s")).toBe(60);
  paused.runTo(420);
  control.runTo(300);
  const down = Number(control.value("src1", "time_down_unplanned_s"));
  expect(down).toBeGreaterThan(0);
  expect(read("time_down_unplanned_s")).toBeCloseTo(60 + down, 6);
  expect(read("good_count")).toBe(Number(control.value("src1", "good_count")));
  expect(read("cycle_progress")).toBeCloseTo(Number(control.value("src1", "cycle_progress")), 6);
});

test("changeovers cannot target untracked batch stations", () => {
  expect(() => flowRig([flow([sourceStage(10, 1), pack])], { shifts })).toThrow(
    /Unknown changeover station 'src1'/,
  );
});

test("minor stops suspend the active serial and depend on processing time, not step size", () => {
  const minor_stops = { rate_per_hour: 180, mean_s: 5 };
  const create = () => flowRig([flow([sourceStage(30, 1), { ...pack, minor_stops }], { serials })]);
  const rig = create();
  const packed: number[] = [];
  rig.engine.bus.on("flow:serial", (event) => {
    if (event.station === "pack") packed.push(event.serialSeq);
  });
  const read = (member: string) => rig.value("pack", member);
  rig.runTo(30);
  expect(read("time_starved_s")).toBe(30);
  expect(read("time_down_unplanned_s")).toBe(0);
  let stopped = 0;
  rig.runTo(3600, 0.5, () => {
    if (read("stop_reason") !== "minor_stop") return;
    expect(read("state_label")).toBe("down_unplanned");
    expect(read("serial_seq")).toBe(packed.length + 1);
    const progress = Number(read("cycle_progress"));
    expect(progress).toBeGreaterThan(0);
    expect(Number(read("time_running_s"))).toBeCloseTo((packed.length + progress) * 10, 6);
    stopped++;
  });
  expect(stopped).toBeGreaterThan(200);
  expect(stopped).toBeLessThan(1100);
  expect(packed.length).toBeGreaterThan(110);
  expect(packed).toEqual(Array.from({ length: packed.length }, (_, i) => i + 1));
  expect(rig.value("src1", "time_down_unplanned_s")).toBe(0);
  const coarse = create();
  coarse.runTo(3600, 3600);
  for (const name of [
    "time_down_unplanned_s",
    "time_running_s",
    "time_starved_s",
    "good_count",
    "cycle_progress",
  ])
    expect(Number(coarse.value("pack", name))).toBeCloseTo(Number(read(name)), 6);
});
