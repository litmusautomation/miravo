import { expect, test } from "bun:test";
import { fixture } from "./line-fixture.ts";

type Engine = ReturnType<typeof fixture>;
const read = (e: Engine, id: string, name: string) =>
  e.runtime.getAssets().get(id)?.members.get(name)?.value;
const roomy = { capacity: 1000, initial: 0 };

function cycles(cv: number): number[] {
  const e = fixture(1, false, undefined, 0, [10, 10, 10], roomy, cv);
  const seen: number[] = [];
  let parts = 0;
  for (let t = 1; t <= 7200; t++) {
    e.scheduler.tick();
    const good = Number(read(e, "a", "good_count"));
    if (good > parts) seen.push(Number(read(e, "a", "actual_cycle_time")));
    parts = good;
  }
  return seen;
}

test("each part takes its own cycle, never faster than ideal, averaging ideal × (1 + cv·√(2/π))", () => {
  const seen = cycles(0.05);
  expect(seen.length).toBeGreaterThan(650);
  expect(Math.min(...seen)).toBeGreaterThanOrEqual(10);
  expect(Math.max(...seen)).toBeGreaterThan(10.8);
  expect(new Set(seen.map((c) => c.toFixed(3))).size).toBeGreaterThan(400);
  const mean = seen.reduce((a, b) => a + b, 0) / seen.length;
  // 10 × (1 + 0.05 × 0.798) = 10.40
  expect(mean).toBeGreaterThan(10.3);
  expect(mean).toBeLessThan(10.5);
});

test("the same seed draws the same cycles; cycle_cv 0 runs every part at ideal", () => {
  expect(cycles(0.05)).toEqual(cycles(0.05));
  const exact = cycles(0);
  expect(exact.length).toBe(720);
  expect(new Set(exact)).toEqual(new Set([10]));
});

test("with spread on, faster stations still pace to the feed: no starving, buffers near half", () => {
  const e = fixture(1, false, undefined, 0, [10, 9, 8.5], { capacity: 20, initial: 10 }, 0.02);
  for (let t = 1; t <= 7200; t++) {
    e.scheduler.tick();
    if (t <= 60) continue;
    for (const b of e.runtime.lines.summary()[0]?.buffers ?? []) {
      expect(b.level).toBeGreaterThanOrEqual(6);
      expect(b.level).toBeLessThanOrEqual(14);
    }
  }
  for (const id of ["b", "c"]) expect(read(e, id, "time_starved_s")).toBe(0);
  const bottleneck = Number(read(e, "a", "good_count"));
  for (const id of ["b", "c"])
    expect(Math.abs(Number(read(e, id, "good_count")) - bottleneck)).toBeLessThanOrEqual(5);
});
