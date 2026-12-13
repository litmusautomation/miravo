import { describe, expect, test } from "bun:test";
import {
  createPalletStack,
  layerOf,
  stagingTarget,
} from "../src/floor/layouts/proveit-kestrel-pharma/pallet-stack";
import { coherentLine } from "../src/floor/use-floor-feed";

const LIFT_S = 5;

/** A stack drawn with `n` cases, as the floor first sees the plant. */
function stackOf(n: number) {
  const stack = createPalletStack();
  stack.settle(n, 0);
  return stack;
}

/**
 * Books `count` lifts the way the floor does in one feed update: each takes its slot, then the one
 * trolley runs them back to back from `free`. Returns the slots in execution order.
 */
function burst(
  stack: ReturnType<typeof createPalletStack>,
  delta: 1 | -1,
  count: number,
  free: number,
): (number | null)[] {
  const slots: (number | null)[] = [];
  for (let i = 0; i < count; i++) {
    const slot = stack.next(delta);
    slots.push(slot);
    const start = free + i * LIFT_S;
    stack.book(delta, delta === 1 ? start + LIFT_S : start);
  }
  return slots;
}

describe("Kestrel pallet stack", () => {
  test("two shipments in one update pick the top case first, then the one under it", () => {
    for (const free of [0, 30]) {
      const stack = stackOf(13);
      expect(burst(stack, -1, 2, free)).toEqual([13, 12]);
      expect([13, 12].map(layerOf)).toEqual([1, 0]);
      stack.advance(free);
      expect(stack.shown()).toBe(12);
      stack.advance(free + LIFT_S);
      expect(stack.shown()).toBe(11);
    }
  });

  test("two arrivals in one update fill 12 then 13, opening the second layer on the second drop", () => {
    for (const free of [0, 30]) {
      const stack = stackOf(11);
      expect(burst(stack, 1, 2, free)).toEqual([12, 13]);
      stack.advance(free + LIFT_S);
      expect(stack.shown()).toBe(12);
      stack.advance(free + 2 * LIFT_S);
      expect(stack.shown()).toBe(13);
    }
  });

  test("a pick booked behind a pending drop takes the case that drop brings", () => {
    const stack = stackOf(12);
    expect(burst(stack, 1, 1, 30)).toEqual([13]);
    expect(stack.next(-1)).toBe(13);
  });

  test("a pick with every case already booked away gets no slot", () => {
    const stack = stackOf(1);
    burst(stack, -1, 1, 0);
    expect(stack.next(-1)).toBeNull();
  });

  test("a count that moved with no drawn lift reaches the drawing only after the polling lag", () => {
    const stack = stackOf(13);
    stack.settle(10, 100);
    stack.settle(10, 102);
    expect(stack.shown()).toBe(13);
    stack.settle(10, 104);
    expect(stack.shown()).toBe(10);
  });

  test("a count that catches up with the booked lifts within the lag leaves the drawing alone", () => {
    const stack = stackOf(11);
    burst(stack, 1, 1, 0);
    stack.settle(11, 100);
    stack.settle(12, 101);
    stack.settle(12, 110);
    expect(stack.shown()).toBe(11);
  });

  test("the staging lane holds what fits from the warehouse, not the whole dock stock", () => {
    expect(stagingTarget(8532, 0, 48, false)).toBe(48);
    expect(stagingTarget(10, 0, 48, false)).toBe(10);
  });

  test("while a trailer loads, the lane runs down with its picks and is restocked only once empty", () => {
    expect(stagingTarget(8532, 30, 48, true)).toBe(30);
    expect(stagingTarget(8532, 0, 48, true)).toBe(48);
    expect(stagingTarget(20, 30, 48, true)).toBe(20);
  });
});

describe("floor feed line", () => {
  const owned = new Set(["packer", "dock"]);
  const line = (good: number, level: number) => ({
    line: "dispatch",
    stations: [
      { id: "packer", state: "running", good, scrap: 0 },
      { id: "dock", state: "running", good: 0, scrap: 0 },
    ],
    buffers: [{ after: "packer", level, capacity: 100 }],
  });

  test("counts and buffers come together from the latest tick, never a tick count with a polled buffer", () => {
    const polled = line(3, 0);
    const ticked = [line(5, 2)];
    expect(coherentLine(ticked, polled, owned)).toBe(ticked[0]);
    expect(coherentLine([], polled, owned)).toBe(polled);
    expect(coherentLine(undefined, undefined, owned)).toBeUndefined();
  });
});
