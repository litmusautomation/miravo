import { describe, expect, test } from "bun:test";
import {
  extractLitmusEdgeVersion,
  litmusEdgeVersionWarning,
  MIN_TESTED_LITMUS_EDGE_VERSION,
} from "./le-version.ts";

describe("Litmus Edge version check", () => {
  test("does not warn for versions at or above the minimum tested version", () => {
    expect(litmusEdgeVersionWarning(MIN_TESTED_LITMUS_EDGE_VERSION)).toBeUndefined();
    expect(litmusEdgeVersionWarning("4.0.11")).toBeUndefined();
  });

  test("warns for versions below the minimum tested version", () => {
    expect(litmusEdgeVersionWarning("4.0.9")).toBe(
      "Integration may not work as expected. Minimum tested Litmus Edge version: v4.0.10.",
    );
  });

  test("does not warn for missing or unparsable versions", () => {
    expect(litmusEdgeVersionWarning(undefined)).toBeUndefined();
    expect(litmusEdgeVersionWarning("edge-current")).toBeUndefined();
  });

  test("extracts the devinfo firmware version", () => {
    expect(extractLitmusEdgeVersion({ firmwareVersion: "4.0.8" })).toBe("4.0.8");
    expect(extractLitmusEdgeVersion({ version: "1.4.5" })).toBeUndefined();
    expect(extractLitmusEdgeVersion({ productVersion: "4.0.9" })).toBeUndefined();
  });
});
