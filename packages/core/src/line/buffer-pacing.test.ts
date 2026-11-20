import { expect, test } from "bun:test";
import { fixture } from "./line-fixture.ts";

type Engine = ReturnType<typeof fixture>;
const read = (e: Engine, id: string, name: string) =>
  e.runtime.getAssets().get(id)?.members.get(name)?.value;
const levels = (e: Engine) => (e.runtime.lines.summary()[0]?.buffers ?? []).map((b) => b.level);
const buffer = { capacity: 20, initial: 10 };
const line = () => fixture(1, false, undefined, 0, [10, 9, 8.5], buffer);

test("faster stations pace to the feed and hold every buffer around half full for two hours", () => {
  const e = line();
  for (let t = 1; t <= 7200; t++) {
    e.scheduler.tick();
    if (t <= 60) continue;
    for (const level of levels(e)) {
      expect(level).toBeGreaterThanOrEqual(9);
      expect(level).toBeLessThanOrEqual(11);
    }
    for (const id of ["b", "c"]) expect(read(e, id, "state_label")).toBe("running");
  }
  for (const id of ["b", "c"]) expect(read(e, id, "time_starved_s")).toBe(0);
  const bottleneck = Number(read(e, "a", "good_count"));
  for (const id of ["b", "c"])
    expect(Math.abs(Number(read(e, id, "good_count")) - bottleneck)).toBeLessThanOrEqual(2);
});

test("a buffer before a stopped station fills, then drains back to half after recovery", () => {
  const e = line();
  for (let i = 0; i < 600; i++) e.scheduler.tick();
  e.runtime.triggerFault("c", "stop");
  for (let i = 0; i < 120; i++) e.scheduler.tick();
  const filled = levels(e)[1] ?? 0;
  expect(filled).toBeGreaterThanOrEqual(19);
  expect(filled).toBeLessThanOrEqual(20);
  e.runtime.clearFault("c", "stop");
  let settled = 0;
  for (let t = 1; t <= 1800 && !settled; t++) {
    e.scheduler.tick();
    if ((levels(e)[1] ?? 0) <= 10) settled = t;
  }
  expect(settled).toBeGreaterThan(0);
  expect(settled).toBeLessThanOrEqual(900);
  for (let i = 0; i < 600; i++) {
    e.scheduler.tick();
    expect(levels(e)[1]).toBeGreaterThanOrEqual(9);
    expect(levels(e)[1]).toBeLessThanOrEqual(11);
  }
});

test("a stopped upstream is not paced: downstream drains at its own speed then starves", () => {
  const e = line();
  for (let i = 0; i < 600; i++) e.scheduler.tick();
  e.runtime.triggerFault("a", "stop");
  e.scheduler.tick();
  const before = Number(read(e, "b", "good_count"));
  for (let i = 0; i < 80; i++) e.scheduler.tick();
  expect(read(e, "b", "state_label")).toBe("running");
  for (let i = 0; i < 20; i++) e.scheduler.tick();
  expect(read(e, "b", "state_label")).toBe("starved");
  expect(Number(read(e, "b", "good_count")) - before).toBeGreaterThanOrEqual(10);
  expect(Number(read(e, "b", "good_count")) - before).toBeLessThanOrEqual(12);
  expect(levels(e)[0]).toBe(0);
});
