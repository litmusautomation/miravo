import { describe, expect, test } from "bun:test";
import { DEFAULT_SATURATION_THRESHOLD, HealthTracker } from "./health-tracker.ts";

describe("HealthTracker", () => {
  test("starts healthy with zero pending and completed", () => {
    const tracker = new HealthTracker();
    const snap = tracker.snapshot();
    expect(snap.state).toBe("healthy");
    expect(snap.pendingWorkCount).toBe(0);
    expect(snap.completedLastTick).toBe(0);
  });

  test("stays healthy when pending work is zero", () => {
    const tracker = new HealthTracker();
    const t = tracker.update(0, 100);
    expect(t.current).toBe("healthy");
    expect(t.changed).toBe(false);
    expect(tracker.snapshot().completedLastTick).toBe(100);
  });

  test("transitions to busy when pending work appears", () => {
    const tracker = new HealthTracker();
    const t = tracker.update(10, 50);
    expect(t.previous).toBe("healthy");
    expect(t.current).toBe("busy");
    expect(t.changed).toBe(true);
    expect(tracker.snapshot().pendingWorkCount).toBe(10);
  });

  test("stays busy below saturation threshold", () => {
    const tracker = new HealthTracker();
    for (let i = 0; i < DEFAULT_SATURATION_THRESHOLD - 1; i++) {
      const t = tracker.update(5, 10);
      expect(t.current).toBe("busy");
    }
  });

  test("transitions to saturated at threshold", () => {
    const tracker = new HealthTracker();
    for (let i = 0; i < DEFAULT_SATURATION_THRESHOLD - 1; i++) {
      tracker.update(5, 10);
    }
    const t = tracker.update(5, 10);
    expect(t.previous).toBe("busy");
    expect(t.current).toBe("saturated");
    expect(t.changed).toBe(true);
  });

  test("stays saturated beyond threshold", () => {
    const tracker = new HealthTracker();
    for (let i = 0; i < DEFAULT_SATURATION_THRESHOLD + 3; i++) {
      tracker.update(5, 10);
    }
    const t = tracker.update(5, 10);
    expect(t.current).toBe("saturated");
    expect(t.changed).toBe(false);
  });

  test("recovers to healthy when pending work clears", () => {
    const tracker = new HealthTracker();
    for (let i = 0; i < DEFAULT_SATURATION_THRESHOLD; i++) {
      tracker.update(5, 10);
    }
    expect(tracker.snapshot().state).toBe("saturated");

    const t = tracker.update(0, 15);
    expect(t.previous).toBe("saturated");
    expect(t.current).toBe("healthy");
    expect(t.changed).toBe(true);
    expect(tracker.snapshot().pendingWorkCount).toBe(0);
  });

  test("resets pressured tick counter on recovery", () => {
    const tracker = new HealthTracker();
    for (let i = 0; i < DEFAULT_SATURATION_THRESHOLD - 1; i++) {
      tracker.update(5, 10);
    }
    expect(tracker.snapshot().state).toBe("busy");

    tracker.update(0, 10);
    expect(tracker.snapshot().state).toBe("healthy");

    tracker.update(5, 10);
    expect(tracker.snapshot().state).toBe("busy");
  });

  test("supports custom threshold", () => {
    const tracker = new HealthTracker(2);
    tracker.update(5, 10);
    expect(tracker.snapshot().state).toBe("busy");

    const t = tracker.update(5, 10);
    expect(t.current).toBe("saturated");
    expect(t.changed).toBe(true);
  });

  test("snapshot reflects latest update values", () => {
    const tracker = new HealthTracker();
    tracker.update(100, 200);
    const snap = tracker.snapshot();
    expect(snap.pendingWorkCount).toBe(100);
    expect(snap.completedLastTick).toBe(200);
  });
});
