import { expect, test } from "bun:test";
import { beltOf, TEST_STOP } from "../src/floor/runtime/belts";
import { createLineSim, resyncLine, stepLine } from "../src/floor/runtime/line-sim";
import { BELTS, FakeFeed, IDS, ROBOTS } from "./floor-fakes";

function setup(good: number, capacity: number) {
  const sim = createLineSim({ ids: IDS, robots: ROBOTS, belts: BELTS, depth: ([x, y]) => x + y });
  const feed = new FakeFeed();
  feed.set(IDS.packer, { good });
  feed.params.set(`${IDS.amr}/parts_per_tote`, capacity);
  feed.members.set(`${IDS.amr}/running`, 1);
  feed.members.set(`${IDS.amr}/pick_count`, 0);
  const run = (frames: number) => {
    for (let i = 0; i < frames; i++) stepLine(sim, feed, 1 / 30, feed.time++ / 30, false);
  };
  return { sim, feed, run };
}

test.each(["open", "resync", "tracking"])(
  "%s waits for pick_count rather than replaying completed totes",
  (timing) => {
    const { sim, feed, run } = setup(39, 10);
    if (timing !== "open") {
      feed.members.set(`${IDS.amr}/committed_parts`, 30);
      feed.members.set(`${IDS.amr}/dispatched_totes`, 3);
      feed.members.set(`${IDS.amr}/pick_count`, 3);
      run(1);
      if (timing === "resync") resyncLine(sim);
    } else {
      feed.params.delete(`${IDS.amr}/parts_per_tote`);
      feed.members.delete(`${IDS.amr}/pick_count`);
      run(1);
    }
    feed.members.delete(`${IDS.amr}/pick_count`);
    feed.set(IDS.packer, { good: 40 });
    feed.members.set(`${IDS.amr}/committed_parts`, 40);
    feed.members.set(`${IDS.amr}/dispatched_totes`, 4);
    run(1);
    expect(sim.pack.swap.t).toBe(-1);
    feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
    feed.members.set(`${IDS.amr}/pick_count`, 3);
    const belt = beltOf(sim.belts, "test");
    if (!belt) throw new Error("Missing inspection belt");
    belt.items.push({ x: TEST_STOP, push: 0, out: true });
    run(2700);
    expect(sim.pack.amr.trips).toBe(1);
    expect(sim.pack.count).toBe(0);
    expect(sim.pack.unstaged).toBe(0);
    expect(sim.pack.lane.has).toBe(false);
  },
);

test("one delayed 20-part dispatch consumes both tens after a capacity change", () => {
  const { sim, feed, run } = setup(20, 20);
  feed.members.set(`${IDS.amr}/committed_parts`, 0);
  feed.members.set(`${IDS.amr}/dispatched_totes`, 0);
  run(1);
  feed.members.set(`${IDS.amr}/committed_parts`, 20);
  run(1);
  feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
  run(1);
  feed.members.set(`${IDS.amr}/dispatched_totes`, 1);
  run(1500);
  expect(sim.pack.amr.trips).toBe(1);
  expect(sim.pack.unstaged).toBe(0);
  expect(sim.pack.count).toBe(0);
});

test.each(["open", "resync", "late details"])(
  "%s waits for the packer before exchanging a committed tote",
  (timing) => {
    const { sim, feed, run } = setup(9, 10);
    if (timing !== "open") run(1);
    if (timing === "resync") resyncLine(sim);
    feed.members.set(`${IDS.amr}/committed_parts`, 10);
    feed.members.set(`${IDS.amr}/dispatched_totes`, 1);
    run(1);
    expect(sim.pack.swap.t).toBe(-1);
    const belt = beltOf(sim.belts, "test");
    if (!belt) throw new Error("Missing inspection belt");
    belt.items.push({ x: TEST_STOP, push: 0, out: true });
    feed.set(IDS.packer, { good: 10 });
    run(1500);
    expect(sim.pack.amr.trips).toBe(1);
    expect(sim.pack.count).toBe(0);
    expect(sim.pack.unstaged).toBe(0);
  },
);
