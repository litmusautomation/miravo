import { describe, expect, test } from "bun:test";
import { formatLargeIntegerCount } from "../src/lib/format.ts";
import { nextHealthStatusFilter } from "../src/pages/fleet-status.tsx";

describe("formatLargeIntegerCount", () => {
  test("matches locale grouping below 1M", () => {
    expect(formatLargeIntegerCount(385_734)).toBe((385_734).toLocaleString());
  });

  test("is shorter than full grouping at 1M+", () => {
    const n = 1_500_000;
    expect(formatLargeIntegerCount(n).length).toBeLessThan(n.toLocaleString().length);
  });
});

describe("nextHealthStatusFilter", () => {
  test("switches to the advertised target when another status filter is active", () => {
    expect(nextHealthStatusFilter("healthy", "faulted")).toBe("faulted");
  });

  test("clears the filter only when the advertised target is already active", () => {
    expect(nextHealthStatusFilter("faulted", "faulted")).toBe("");
    expect(nextHealthStatusFilter("healthy", "healthy")).toBe("");
  });
});
