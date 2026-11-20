import { expect, test } from "bun:test";
import { calculateOEE } from "@miravo/shared";
import { fixture } from "./line-fixture.ts";

type Engine = ReturnType<typeof fixture>;
const read = (e: Engine, id: string, name: string) =>
  e.runtime.getAssets().get(id)?.members.get(name)?.value;
const labels = (e: Engine) => ["a", "b", "c"].map((id) => String(read(e, id, "state_label")));
const performance = (e: Engine, id: string) =>
  calculateOEE({
    time_running_s: Number(read(e, id, "time_running_s")),
    scheduled_time_s: Number(read(e, id, "scheduled_time_s")),
    good_count: Number(read(e, id, "good_count")),
    scrap_count: Number(read(e, id, "scrap_count")),
    ideal_cycle_time: Number(read(e, id, "ideal_cycle_time")),
  }).performance;

test("station 10% faster than the bottleneck follows the feed and never flips to starved", () => {
  const e = fixture(1, false, undefined, 0, [10, 10, 9]);
  let flips = 0;
  let previous = "";
  for (let t = 1; t <= 3600; t++) {
    e.scheduler.tick();
    for (const buffer of e.runtime.lines.summary()[0]?.buffers ?? [])
      expect(buffer.level).toBeGreaterThanOrEqual(0);
    const label = String(read(e, "c", "state_label"));
    if (t > 30 && previous && label !== previous) flips++;
    if (t > 30) expect(label).toBe("running");
    previous = label;
  }
  expect(flips).toBe(0);
  expect(read(e, "c", "time_starved_s")).toBe(0);
  expect(read(e, "c", "time_running_s")).toBe(3600);
  expect(read(e, "b", "good_count")).toBe(360);
  expect(read(e, "c", "good_count")).toBe(360);
  expect(performance(e, "c")).toBeCloseTo(0.9, 2);
  expect(performance(e, "b")).toBeCloseTo(1, 2);
});

test("stopping the feed starves downstream after its buffer drains and recovery restores running", () => {
  const e = fixture(1, false, undefined, 0, [8, 10, 9]);
  for (let i = 0; i < 100; i++) e.scheduler.tick();
  expect(labels(e)[2]).toBe("running");
  e.runtime.triggerFault("a", "stop");
  e.scheduler.tick();
  expect(labels(e)).toEqual(["down_unplanned", "running", "running"]);
  for (let i = 0; i < 60; i++) e.scheduler.tick();
  expect(labels(e)).toEqual(["down_unplanned", "starved", "starved"]);
  expect(Number(read(e, "c", "time_starved_s"))).toBeGreaterThan(20);
  for (const buffer of e.runtime.lines.summary()[0]?.buffers ?? []) expect(buffer.level).toBe(0);
  e.runtime.clearFault("a", "stop");
  for (let i = 0; i < 40; i++) e.scheduler.tick();
  expect(labels(e)).toEqual(["running", "running", "running"]);
});
