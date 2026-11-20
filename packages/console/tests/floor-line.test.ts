import { describe, expect, test } from "bun:test";
import { beltOf, GAP } from "../src/floor/runtime/belts";
import { stepLine } from "../src/floor/runtime/line-sim";
import { MAX_DIE_CREDITS } from "../src/floor/runtime/press-cell";
import { createPlant, IDS } from "./floor-fakes";

describe("press cell", () => {
  for (const speed of [5, 10]) {
    test(`one stroke per part at ${speed}x`, () => {
      const p = createPlant({ speed });
      p.run(240);
      const { strokes, loads, unloads } = p.sim.press.counts;
      expect(loads).toBeGreaterThan(30);
      expect(Math.abs(strokes - loads)).toBeLessThanOrEqual(1);
      expect(loads - unloads).toBeGreaterThanOrEqual(0);
      expect(loads - unloads).toBeLessThanOrEqual(1);
    });
  }

  test("a burst of press counts with an empty die caps at 3 pending parts", () => {
    const p = createPlant({ speed: 1 });
    p.sim.press.die.good = 0;
    p.feed.set(IDS.press, { good: 10 });
    stepLine(p.sim, p.feed, 1 / 20, 0, false);
    expect(p.sim.press.die.done).toBe(MAX_DIE_CREDITS);
  });
});

describe("belts", () => {
  function checkBelts(p: ReturnType<typeof createPlant>, last: Map<object, number>): void {
    const wash = beltOf(p.sim.belts, "wash");
    for (const b of p.sim.belts) {
      const riding = b.items.filter((i) => !i.push).sort((a, c) => a.x - c.x);
      for (let k = 1; k < riding.length; k++)
        expect((riding[k]?.x ?? 0) - (riding[k - 1]?.x ?? 0)).toBeGreaterThanOrEqual(GAP - 1e-6);
      for (const it of b.items) {
        const start = b.id === "feed" ? (wash?.x1 ?? b.x0) : b.x0;
        expect(it.x).toBeGreaterThanOrEqual(start - 1e-6);
        const prev = last.get(it);
        if (prev !== undefined && !it.push) expect(it.x).toBeGreaterThanOrEqual(prev - 1e-9);
        last.set(it, it.x);
      }
    }
  }

  test("keep the gap and never go backwards in a normal run", () => {
    const p = createPlant({ speed: 1, periodSimS: 12 });
    const last = new Map<object, number>();
    p.run(200, () => checkBelts(p, last));
    expect(p.sim.press.counts.loads).toBeGreaterThan(5);
  });

  test("keep the gap and back up onto the wash end when the press stalls", () => {
    const p = createPlant({ speed: 1, periodSimS: 6 });
    p.forcePhase = 3;
    const last = new Map<object, number>();
    p.run(300, () => checkBelts(p, last));
    const feed = beltOf(p.sim.belts, "feed");
    const wash = beltOf(p.sim.belts, "wash");
    expect(p.sim.press.counts.loads).toBe(0);
    expect(feed?.items.length).toBeGreaterThanOrEqual(4);
    const washItems = wash?.items ?? [];
    expect(washItems.length).toBeGreaterThan(0);
    for (const it of washItems) expect(it.x).toBeLessThanOrEqual((wash?.x1 ?? 0) + 2.9 + 1e-6);
  });
});

describe("resync", () => {
  test("a station count jump over 2 empties the belts and re-baselines the counters", () => {
    const p = createPlant({ speed: 1 });
    p.run(60);
    expect(p.sim.belts.some((b) => b.items.length > 0)).toBe(true);
    const good = p.feed.station(IDS.wash)?.good ?? 0;
    p.feed.set(IDS.wash, { good: good + 3 });
    stepLine(p.sim, p.feed, 0, p.t, false);
    for (const b of p.sim.belts) {
      expect(b.items.length).toBe(0);
    }
    expect(p.sim.press.die.has).toBe(false);
    expect(p.sim.press.die.done).toBe(0);
    expect(p.sim.press.chute.x).toBeNull();
    stepLine(p.sim, p.feed, 1 / 20, p.t, false);
    expect(beltOf(p.sim.belts, "wash")?.good).toBe(good + 3);
    expect(p.sim.press.die.good).toBe(p.feed.station(IDS.press)?.good ?? -2);
  });

  test("a jump of exactly 2 is replayed, not resynced", () => {
    const p = createPlant({ speed: 1 });
    p.run(60);
    const riding = p.sim.belts.reduce((n, b) => n + b.items.length, 0);
    expect(riding).toBeGreaterThan(0);
    const good = p.feed.station(IDS.wash)?.good ?? 0;
    p.feed.set(IDS.wash, { good: good + 2 });
    stepLine(p.sim, p.feed, 1 / 20, p.t, false);
    expect(p.sim.belts.reduce((n, b) => n + b.items.length, 0)).toBeGreaterThanOrEqual(riding);
  });
});

describe("robots", () => {
  test("the unload robot moves one part per count of its own station and freezes while it is down", () => {
    const plant = createPlant({ speed: 1 });
    const robot = plant.sim.robots[0];
    if (!robot) throw new Error("plant has no unload robot");
    plant.run(60);
    const own = plant.feed.station(IDS.robot)?.good ?? 0;
    expect(own).toBeGreaterThan(2);
    expect(own - robot.state.moved).toBeGreaterThanOrEqual(0);
    expect(own - robot.state.moved).toBeLessThanOrEqual(1);
    for (let n = 0; n < 400 && robot.state.step < 2; n++) plant.run(0.05);
    expect(robot.state.step).toBeGreaterThanOrEqual(2);
    plant.feed.set(IDS.robot, { state: "down_unplanned" });
    plant.run(0.05);
    const held = robot.state.tip;
    const moved = robot.state.moved;
    plant.run(20);
    expect(robot.state.tip).toBe(held);
    expect(robot.state.moved).toBe(moved);
    plant.feed.set(IDS.robot, { state: "running" });
    plant.run(30);
    expect(robot.state.moved).toBeGreaterThan(moved);
  });
});
