import { describe, expect, test } from "bun:test";
import { resolveSimEpochMs, simSecondsToEpochMs } from "./sim-time.ts";

describe("simSecondsToEpochMs", () => {
  const anchor = 1_700_000_000_000;

  test("maps simulation seconds to sim-anchored epoch ms", () => {
    expect(simSecondsToEpochMs(anchor, 0)).toBe(1_700_000_000_000);
    expect(simSecondsToEpochMs(anchor, 1)).toBe(1_700_000_001_000);
    expect(simSecondsToEpochMs(anchor, 42.5)).toBe(1_700_000_042_500);
  });

  test("negative sim seconds subtracts from anchor", () => {
    expect(simSecondsToEpochMs(anchor, -1)).toBe(1_699_999_999_000);
  });
});

describe("resolveSimEpochMs", () => {
  const anchor = 1_700_000_000_000;
  const fallback = 1_600_000_000_000;

  test("uses anchor when present", () => {
    expect(resolveSimEpochMs(anchor, 10, () => fallback)).toBe(1_700_000_010_000);
  });

  test("falls back to nowMs when anchor is null", () => {
    expect(resolveSimEpochMs(null, 10, () => fallback)).toBe(1_600_000_010_000);
  });

  test("does not call fallback when anchor is present", () => {
    let called = false;
    resolveSimEpochMs(anchor, 0, () => {
      called = true;
      return fallback;
    });
    expect(called).toBe(false);
  });
});
