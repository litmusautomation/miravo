import { describe, expect, test } from "bun:test";
import { beltOf, TEST_STOP } from "../src/floor/runtime/belts";
import { createLineSim, stepLine } from "../src/floor/runtime/line-sim";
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

describe("AMR", () => {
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
