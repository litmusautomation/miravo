import { describe, expect, test } from "bun:test";
import { beltOf, TEST_STOP } from "../src/floor/runtime/belts";
import { createLineSim, resyncLine, stepLine } from "../src/floor/runtime/line-sim";
import { AMR_LEGS, slotTip, TOTE, TOTE_OPEN, TOTE_RIM } from "../src/floor/runtime/packing";
import { solve, type V3 } from "../src/floor/runtime/robot-motion";
import { BELTS, FakeFeed, IDS, ROBOTS } from "./floor-fakes";

const PACKER = ROBOTS[1];
if (!PACKER) throw new Error("fixture has no packer");
const CLEARANCE = 10;

const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const make = () =>
  createLineSim({ ids: IDS, robots: ROBOTS, belts: BELTS, depth: (p) => p[0] + p[1] });

describe("packing robot", () => {
  test("solve reaches every slot with the wrist above the rim", () => {
    const sim = make();
    expect(sim.slots.length).toBe(TOTE.cols * TOTE.rows * TOTE.layers);
    const S0: V3 = [PACKER.base[0], PACKER.base[1], PACKER.shoulder];
    for (let n = 0; n < sim.slots.length; n++) {
      const tip = slotTip(sim.slots, n);
      const { E, W } = solve(PACKER, tip);
      expect(W).toEqual([tip[0], tip[1], tip[2] + PACKER.tool]);
      expect(dist(S0, E)).toBeCloseTo(PACKER.L1, 6);
      expect(dist(E, W)).toBeCloseTo(PACKER.L2, 6);
      expect(W[2]).toBeGreaterThanOrEqual(TOTE_RIM + CLEARANCE);
    }
  });

  test("a full tote is packed slot by slot and the wrist clears the rim over the tote the whole way", () => {
    const sim = make();
    const feed = new FakeFeed();
    const packer = sim.robots[1];
    const testBelt = beltOf(sim.belts, "test");
    if (!packer || !testBelt) throw new Error("sim has no packer or test belt");
    sim.pack.count = 0;
    const S0: V3 = [PACKER.base[0], PACKER.base[1], PACKER.shoulder];
    let placedAt = 0;
    let minWrist = Infinity;
    feed.set(IDS.packer, { good: 0 });
    stepLine(sim, feed, 1 / 60, 0, false);
    const stock = () => {
      testBelt.items.push({ x: TEST_STOP, push: 0, out: true });
      feed.set(IDS.packer, { good: placedAt + 1 });
    };
    stock();
    for (let n = 0; n < 36 * 700 && placedAt < 36; n++) {
      const movedBefore = packer.state.moved;
      stepLine(sim, feed, 1 / 60, n / 60, false);
      const { E, W } = solve(PACKER, packer.state.tip);
      const over =
        packer.state.tip[0] > TOTE.x - 4 &&
        packer.state.tip[0] < TOTE.x + TOTE_OPEN.w + 4 &&
        packer.state.tip[1] > TOTE.y - 4 &&
        packer.state.tip[1] < TOTE.y + TOTE_OPEN.d + 4;
      if (over) minWrist = Math.min(minWrist, W[2]);
      expect(dist(S0, E)).toBeCloseTo(PACKER.L1, 6);
      if (packer.state.moved > movedBefore) {
        expect(dist(packer.state.tip, slotTip(sim.slots, placedAt))).toBeLessThan(1e-6);
        placedAt++;
        stock();
      }
    }
    expect(placedAt).toBe(36);
    expect(minWrist).toBeGreaterThanOrEqual(TOTE_RIM + CLEARANCE);
    expect(sim.pack.swap.pending || sim.pack.swap.t >= 0).toBe(true);
  });
});

function packingRun() {
  const sim = make();
  const feed = new FakeFeed();
  const belt = beltOf(sim.belts, "test");
  if (!belt) throw new Error("sim has no inspection belt");
  const run = (frames: number) => {
    for (let i = 0; i < frames; i++) stepLine(sim, feed, 1 / 30, feed.time++ / 30, false);
  };
  return { sim, feed, belt, run };
}

describe("AMR", () => {
  test("ten good packs exchange one tote, wait for dispatch and start the next tote from empty", () => {
    const sim = make();
    const feed = new FakeFeed();
    const belt = beltOf(sim.belts, "test");
    if (!belt) throw new Error("sim has no inspection belt");
    feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
    let frame = 0;
    const run = (seconds: number) => {
      for (let n = 0; n < seconds * 30; n++) stepLine(sim, feed, 1 / 30, frame++ / 30, false);
    };
    const pack = (good: number) => {
      belt.items.push({ x: TEST_STOP, push: 0, out: true });
      feed.set(IDS.packer, { good });
      run(9);
    };
    feed.set(IDS.packer, { good: 10, scrap: 2 });
    run(1);
    expect(sim.pack.count).toBe(0);
    for (let i = 11; i < 20; i++) pack(i);
    expect(sim.pack.count).toBe(9);
    expect(sim.pack.lane.has).toBe(false);
    pack(20);
    expect(sim.pack.count).toBe(0);
    expect(sim.pack.lane.has).toBe(true);
    expect(sim.pack.amr.leg).toBe(-1);
    feed.members.set(`${IDS.amr}/running`, 1);
    run(0.5);
    expect(sim.pack.lane.t).toBeGreaterThan(0);
    feed.members.set(`${IDS.amr}/running`, 0);
    run(2);
    expect(sim.pack.lane.has).toBe(true);
    expect(sim.pack.amr.carrying).toBe(false);
    feed.members.set(`${IDS.amr}/running`, 1);
    run(2);
    expect(sim.pack.amr.carrying).toBe(true);
    pack(21);
    expect(sim.pack.count).toBe(1);
    run(40);
    expect(sim.pack.amr.trips).toBe(1);
    expect(sim.pack.amr.leg).toBe(-1);
  });

  test("a larger tote starts empty after two dispatched tens, live and on reopening", () => {
    const feed = new FakeFeed();
    const sim = make();
    feed.set(IDS.packer, { good: 20 });
    feed.members.set(`${IDS.amr}/committed_parts`, 20);
    feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
    stepLine(sim, feed, 1 / 30, 0, false);
    feed.params.set(`${IDS.amr}/parts_per_tote`, 30);
    for (const floor of [sim, make()]) {
      stepLine(floor, feed, 1 / 30, 1, false);
      expect(floor.pack.count).toBe(0);
    }
    const belt = beltOf(sim.belts, "test");
    if (!belt) throw new Error("sim has no inspection belt");
    for (let good = 21; good <= 50; good++) {
      belt.items.push({ x: TEST_STOP, push: 0, out: true });
      feed.set(IDS.packer, { good });
      if (good === 50) feed.members.set(`${IDS.amr}/committed_parts`, 50);
      for (let i = 0; i < 270; i++) stepLine(sim, feed, 1 / 30, feed.time++ / 30, false);
      expect(sim.pack.lane.has).toBe(good === 50);
    }
  });

  test.each([0, 9, 10, 13])(
    "a delayed dispatch after a suspended resize moves only the full tote from %i packs",
    (good) => {
      const { sim, feed, run } = packingRun();
      feed.set(IDS.packer, { good });
      feed.params.set(`${IDS.amr}/mobile`, 0);
      feed.params.set(`${IDS.amr}/parts_per_tote`, 20);
      feed.members.set(`${IDS.amr}/running`, 1);
      feed.members.set(`${IDS.amr}/committed_parts`, 0);
      feed.members.set(`${IDS.amr}/dispatched_totes`, 0);
      feed.members.set(`${IDS.amr}/pick_count`, 0);
      run(1);
      feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
      run(30);
      feed.params.set(`${IDS.amr}/mobile`, 1);
      run(90);
      expect(sim.pack.lane.has).toBe(false);
      expect(sim.pack.amr.leg).toBe(-1);
      const totes = good >= 10 ? 1 : 0;
      feed.members.set(`${IDS.amr}/committed_parts`, totes * 10);
      feed.members.set(`${IDS.amr}/dispatched_totes`, totes);
      run(2700);
      expect(sim.pack.amr.trips).toBe(totes);
      expect(sim.pack.amr.leg).toBe(-1);
      expect(sim.pack.lane.has).toBe(false);
      expect(sim.pack.count).toBe(good - totes * 10);
    },
  );

  test.each([
    "delayed",
    "same frame",
    "commit first",
    "dispatch first",
    "resync",
    "queued",
    "live",
  ])("a placement after resizing preserves every full tote (%s)", (timing) => {
    const { sim, feed, belt, run } = packingRun();
    const dispatch = (n: number) => {
      feed.members.set(`${IDS.amr}/pick_count`, Math.max(0, n - 1));
      if (timing === "dispatch first") {
        feed.members.set(`${IDS.amr}/dispatched_totes`, n);
        run(1);
      }
      feed.members.set(`${IDS.amr}/committed_parts`, n * 10);
      if (timing === "commit first") run(1);
      feed.members.set(`${IDS.amr}/dispatched_totes`, n);
    };
    const total = timing === "queued" ? 30 : 20;
    feed.set(IDS.packer, { good: total - 1 });
    feed.params.set(`${IDS.amr}/mobile`, 0);
    feed.params.set(`${IDS.amr}/parts_per_tote`, total);
    feed.members.set(`${IDS.amr}/running`, 1);
    dispatch(0);
    run(1);
    feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
    run(30);
    expect(sim.pack.count).toBe(9);
    belt.items.push({ x: TEST_STOP, push: 0, out: true });
    feed.set(IDS.packer, { good: total });
    if (timing === "live") feed.params.set(`${IDS.amr}/mobile`, 1);
    if (timing === "same frame" || timing === "live") dispatch(1);
    run(270);
    if (timing === "live") expect(sim.pack.amr.carrying).toBe(true);
    else expect(sim.pack.amr.leg).toBe(-1);
    if (timing !== "same frame" && timing !== "live") {
      expect(sim.pack.lane.has).toBe(true);
      dispatch(1);
    }
    if (timing === "resync") resyncLine(sim);
    feed.params.set(`${IDS.amr}/mobile`, 1);
    for (let n = 1; n <= total / 10; n++) {
      if (n > 1) dispatch(n);
      run(timing === "queued" && n === 1 ? 750 : 2700);
      expect(sim.pack.amr.trips).toBe(n);
    }
    expect(sim.pack.amr.leg).toBe(-1);
    expect(sim.pack.lane.has).toBe(false);
    expect(sim.pack.swap).toEqual({ pending: false, t: -1 });
    expect(sim.pack.unstaged).toBe(0);
    expect(sim.pack.reserved).toBe(0);
    expect(sim.pack.count).toBe(0);
  });

  test.each(["before", "with", "after"])(
    "dispatch telemetry %s the last part waits for physical placement",
    (timing) => {
      const { sim, feed, belt, run } = packingRun();
      feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
      feed.members.set(`${IDS.amr}/running`, 1);
      feed.members.set(`${IDS.amr}/pick_count`, 0);
      feed.members.set(`${IDS.amr}/dispatched_totes`, 0);
      feed.members.set(`${IDS.amr}/committed_parts`, 0);
      feed.set(IDS.packer, { good: 9 });
      run(1);
      if (timing !== "before") feed.set(IDS.packer, { good: 10 });
      if (timing === "after") run(1);
      feed.members.set(`${IDS.amr}/dispatched_totes`, 1);
      feed.members.set(`${IDS.amr}/committed_parts`, 10);
      if (timing === "before") run(1);
      feed.set(IDS.packer, { good: 10 });
      run(270);
      expect(sim.pack.count).toBe(9);
      expect(sim.pack.amr.leg).toBe(-1);
      belt.items.push({ x: TEST_STOP, push: 0, out: true });
      run(2700);
      expect(sim.pack.amr.trips).toBe(1);
      expect(sim.pack.count).toBe(0);
    },
  );

  test.each(["placing", "exchange", "pickup", "outbound"])(
    "a resize and arm-mode pause during %s keep the last dispatched tote",
    (phase) => {
      const { sim, feed, belt, run } = packingRun();
      feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
      feed.set(IDS.packer, { good: 9 });
      run(1);
      belt.items.push({ x: TEST_STOP, push: 0, out: true });
      feed.set(IDS.packer, { good: 10 });
      feed.members.set(`${IDS.amr}/committed_parts`, 10);
      feed.members.set(`${IDS.amr}/running`, 1);
      run(1);
      const { swap, lane, amr } = sim.pack;
      expect(swap.t).toBe(-1);
      if (phase !== "placing") {
        while (swap.t < 0 && feed.time < 270) run(1);
        expect(swap.t).toBeGreaterThanOrEqual(0);
        expect(sim.robots.find((r) => r.spec.pack)?.state.moved).toBe(1);
        run(15);
      }
      if (phase === "pickup" || phase === "outbound") {
        while (!lane.has && feed.time < 360) run(1);
        run(15);
        expect(lane.t).toBeGreaterThan(0);
      }
      if (phase === "outbound") {
        run(60);
        expect(amr.leg).toBe(0);
      }
      feed.params.set(`${IDS.amr}/parts_per_tote`, 30);
      feed.params.set(`${IDS.amr}/mobile`, 0);
      const before = structuredClone({ exchange: swap.t, lane, amr });
      run(1200);
      expect({ exchange: swap.t, lane, amr }).toEqual(before);
      expect(sim.pack.count).toBe(0);
      feed.params.set(`${IDS.amr}/mobile`, 1);
      run(2700);
      expect(amr.trips).toBe(1);
      expect(amr.leg).toBe(-1);
      expect(lane.has).toBe(false);
      expect(sim.pack.count).toBe(0);
    },
  );

  test("resync and reopen restore only an outstanding dispatch, even while suspended", () => {
    const feed = new FakeFeed();
    feed.set(IDS.packer, { good: 10 });
    feed.members.set(`${IDS.amr}/committed_parts`, 10);
    feed.members.set(`${IDS.amr}/dispatched_totes`, 1);
    feed.members.set(`${IDS.amr}/pick_count`, 0);
    feed.members.set(`${IDS.amr}/running`, 1);
    const sim = make();
    const run = (frames: number) => {
      for (let i = 0; i < frames; i++) stepLine(sim, feed, 1 / 30, feed.time++ / 30, false);
    };
    run(75);
    expect(sim.pack.lane.t).toBeGreaterThan(0);
    resyncLine(sim);
    feed.params.set(`${IDS.amr}/mobile`, 0);
    run(1200);
    expect(sim.pack.amr.trips).toBe(0);
    feed.params.set(`${IDS.amr}/mobile`, 1);
    run(1200);
    expect(sim.pack.amr.trips).toBe(1);
    feed.members.set(`${IDS.amr}/pick_count`, 1);
    resyncLine(sim);
    run(1200);
    expect(sim.pack.amr.trips).toBe(0);
    expect(sim.pack.lane.has).toBe(false);
    feed.set(IDS.packer, { good: 0 });
    feed.members.set(`${IDS.amr}/committed_parts`, 0);
    run(1);
    feed.set(IDS.packer, { good: 1 });
    feed.members.set(`${IDS.amr}/committed_parts`, 10);
    run(1200);
    expect(sim.pack.amr.trips).toBe(0);
  });

  test("capacity edits resize the backlog without cancelling the trip in progress", () => {
    const sim = make();
    const feed = new FakeFeed();
    feed.set(IDS.packer, { good: 59 });
    feed.members.set(`${IDS.amr}/running`, 1);
    const tick = (capacity: number, committed: number) => {
      feed.params.set(`${IDS.amr}/parts_per_tote`, capacity);
      feed.members.set(`${IDS.amr}/committed_parts`, committed);
      stepLine(sim, feed, 1 / 30, feed.time++ / 30, false);
    };
    tick(10, 30);
    sim.pack.lane.has = true;
    for (let i = 0; i < 60; i++) tick(10, 30);
    expect(sim.pack.amr.carrying).toBe(true);
    tick(12, 30);
    expect(sim.pack.count).toBe(5);
    tick(12, 54);
    tick(30, 54);
    expect(sim.pack.count).toBe(5);
    expect(sim.pack.amr.carrying).toBe(true);
    tick(5, 59);
    expect(sim.pack.count).toBe(0);
  });

  test("late commitments correct the fallback and stale readings cannot seed negative fill", () => {
    const sim = make();
    const feed = new FakeFeed();
    feed.params.set(`${IDS.amr}/parts_per_tote`, 30);
    const tick = (good: number, committed: number) => {
      feed.set(IDS.packer, { good });
      feed.members.set(`${IDS.amr}/committed_parts`, committed);
      stepLine(sim, feed, 1 / 30, feed.time++ / 30, false);
    };
    tick(27, -1);
    expect(sim.pack.count).toBe(27);
    tick(27, 20);
    expect(sim.pack.count).toBe(7);
    tick(49, 20);
    expect(sim.pack.count).toBe(29);
    resyncLine(sim);
    tick(49, 20);
    expect(sim.pack.count).toBe(29);
    tick(49, 50);
    expect(sim.pack.count).toBe(0);
    tick(49, 20);
    expect(sim.pack.count).toBe(29);
    tick(1, 20);
    expect(sim.pack.count).toBe(0);
    tick(1, 0);
    expect(sim.pack.count).toBe(1);
  });

  test("a late 50-part batch fills the drawing at 36 but only stages a tote at 50", () => {
    const sim = make();
    const feed = new FakeFeed();
    const belt = beltOf(sim.belts, "test");
    const arm = sim.robots.find((r) => r.spec.pack);
    const last = sim.slots.at(-1);
    if (!belt || !arm || !last) throw new Error("sim has no packing station");
    let frame = 0;
    const run = (good: number) => {
      feed.set(IDS.packer, { good });
      for (let i = 0; i < 270; i++) stepLine(sim, feed, 1 / 30, frame++ / 30, false);
    };
    feed.members.set(`${IDS.amr}/committed_parts`, 20);
    run(70);
    feed.params.set(`${IDS.amr}/parts_per_tote`, 50);
    run(70);
    expect(sim.pack.count).toBe(0);
    run(105);
    for (let good = 106; good < 120; good++) {
      belt.items.push({ x: TEST_STOP, push: 0, out: true });
      run(good);
      expect(sim.pack.count).toBe(good - 70);
      expect(sim.pack.lane.has).toBe(false);
      expect(arm.hooks.placeAt?.()).toEqual([last.x, last.y, last.top]);
      expect(arm.hooks.floorAt?.(last.x, last.y)).toBeCloseTo(last.top);
    }
    belt.items.push({ x: TEST_STOP, push: 0, out: true });
    run(120);
    expect(sim.pack.count).toBe(0);
    expect(sim.pack.lane.has).toBe(true);
  });

  test("late batch data, count jumps and reset rebase the tote without replaying an old pickup", () => {
    const sim = make();
    const feed = new FakeFeed();
    const tick = (good: number) => {
      feed.set(IDS.packer, { good });
      stepLine(sim, feed, 1 / 30, feed.time++, false);
    };
    tick(27);
    feed.params.set(`${IDS.amr}/parts_per_tote`, 10);
    tick(27);
    expect(sim.pack.count).toBe(7);
    tick(39);
    expect(sim.pack.count).toBe(9);
    const belt = beltOf(sim.belts, "test");
    if (!belt) throw new Error("sim has no inspection belt");
    belt.items.push({ x: TEST_STOP, push: 0, out: true });
    for (let i = 0; i < 135; i++) tick(40);
    expect(sim.pack.swap.t).toBeGreaterThan(0);
    feed.members.set(`${IDS.amr}/running`, 1);
    for (let i = 0; i < 300; i++) tick(0);
    expect(sim.pack.count).toBe(0);
    expect(sim.pack.swap.t).toBe(-1);
    expect(sim.pack.lane.has).toBe(false);
    expect(sim.pack.amr.leg).toBe(-1);
    expect(sim.pack.amr.carrying).toBe(false);
  });

  test("takes a full tote, runs every leg in order and returns to the dock", () => {
    const sim = make();
    const feed = new FakeFeed();
    feed.members.set(`${IDS.amr}/running`, 1);
    sim.pack.lane.has = true;
    const seen: number[] = [];
    let carryingWhileAway = false;
    for (let n = 0; n < 60 * 90; n++) {
      stepLine(sim, feed, 1 / 60, n / 60, false);
      const { leg } = sim.pack.amr;
      if (leg >= 0 && seen[seen.length - 1] !== leg) seen.push(leg);
      if (leg >= 0 && AMR_LEGS[leg]?.[0] === "away" && sim.pack.amr.carrying)
        carryingWhileAway = true;
      if (sim.pack.amr.trips === 1 && leg < 0) break;
    }
    expect(seen).toEqual([0, 1, 2, 3, 4]);
    expect(carryingWhileAway).toBe(true);
    expect(sim.pack.amr.trips).toBe(1);
    expect(sim.pack.amr.carrying).toBe(false);
    expect(sim.pack.lane.has).toBe(false);
    expect(sim.pack.amr.at[0]).toBeCloseTo(0, 6);
    expect(sim.pack.amr.at[1]).toBeCloseTo(0, 6);
  });

  test("stands where it is while the engine says it is not moving, then carries on", () => {
    const sim = make();
    const feed = new FakeFeed();
    feed.members.set(`${IDS.amr}/running`, 1);
    sim.pack.lane.has = true;
    for (let n = 0; n < 60 * 6 && sim.pack.amr.leg < 0; n++)
      stepLine(sim, feed, 1 / 60, n / 60, false);
    for (let n = 0; n < 60; n++) stepLine(sim, feed, 1 / 60, n / 60, false);
    expect(sim.pack.amr.leg).toBe(0);
    feed.members.set(`${IDS.amr}/running`, 0);
    const at = [...sim.pack.amr.at];
    for (let n = 0; n < 60 * 30; n++) stepLine(sim, feed, 1 / 60, n / 60, false);
    expect(sim.pack.amr.at).toEqual(at);
    expect(sim.pack.amr.leg).toBe(0);
    feed.members.set(`${IDS.amr}/running`, 1);
    for (let n = 0; n < 60 * 5; n++) stepLine(sim, feed, 1 / 60, n / 60, false);
    expect(sim.pack.amr.at).not.toEqual(at);
  });
});
