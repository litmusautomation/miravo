import { describe, expect, test } from "bun:test";
import {
  formatAssetName,
  formatCount,
  formatIdentifierDisplay,
  matchesAssetFilter,
} from "@/lib/format";

describe("asset labels", () => {
  test("formats plain asset ids", () => {
    expect(formatAssetName("pump-001")).toBe("Pump 001");
    expect(formatAssetName("belt-conveyor-001")).toBe("Belt Conveyor 001");
  });

  test("keeps the template prefix in template asset ids", () => {
    expect(formatAssetName("smart-factory-motor-001")).toBe("Smart Factory Motor 001");
    expect(formatAssetName("smart-factory-conveyor-014")).toBe("Smart Factory Conveyor 014");
  });

  test("acronyms and unit words keep their casing", () => {
    expect(formatAssetName("hvac-rtu-003")).toBe("HVAC RTU 003");
    expect(formatAssetName("cnc-spindle-001")).toBe("CNC Spindle 001");
    expect(formatIdentifierDisplay("speed_rpm")).toBe("Speed RPM");
    expect(formatIdentifierDisplay("output_kw")).toBe("Output kW");
  });

  test("filter matching works on id and formatted name", () => {
    expect(matchesAssetFilter("smart-factory-motor-001", "smart factory")).toBe(true);
    expect(matchesAssetFilter("smart-factory-motor-001", "motor-001")).toBe(true);
    expect(matchesAssetFilter("smart-factory-motor-001", "sf motor")).toBe(false);
  });

  test("counts take a singular noun only for exactly one", () => {
    expect(formatCount(1, "asset")).toBe("1 asset");
    expect(formatCount(0, "asset")).toBe("0 assets");
    expect(formatCount(2, "line")).toBe("2 lines");
  });
});
