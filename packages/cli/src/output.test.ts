import { describe, expect, test } from "bun:test";
import { colors, stripAnsi } from "consola/utils";
import { formatDuration, formatKeyValue, formatTable } from "./output.ts";

describe("formatTable", () => {
  test("aligns columns to widest value", () => {
    const result = formatTable({ name: "Name", sensors: "Sensors" }, [
      { name: "centrifugal-pump", sensors: "5" },
      { name: "conveyor", sensors: "12" },
    ]);
    const lines = result.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Name");
    expect(lines[0]).toContain("Sensors");
    expect(lines[1]).toContain("centrifugal-pump");
    expect(lines[2]).toContain("conveyor");
  });

  test("aligns columns correctly when cells contain ANSI color codes", () => {
    const result = formatTable({ name: colors.dim("Name"), count: colors.dim("Count") }, [
      { name: colors.cyan("short"), count: "1" },
      { name: colors.cyan("much-longer-name"), count: "2" },
    ]);
    const lines = result.split("\n");
    expect(lines).toHaveLength(3);
    const [header, row1, row2] = lines.map((l) => stripAnsi(l));
    const countCol0 = header?.indexOf("Count") ?? -1;
    const countCol1 = row1?.indexOf("1") ?? -1;
    const countCol2 = row2?.indexOf("2") ?? -1;
    expect(countCol0).toBeGreaterThan(0);
    expect(countCol0).toBe(countCol1);
    expect(countCol0).toBe(countCol2);
  });
});

describe("formatKeyValue", () => {
  test("aligns values by padding keys", () => {
    const result = formatKeyValue([
      ["Template", "plant.miravo.yaml"],
      ["Seed", "42"],
    ]);
    const lines = result.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^ {4}Template:/);
    expect(lines[1]).toMatch(/^ {4}Seed:/);
    expect(lines[0]).toContain("plant.miravo.yaml");
    expect(lines[1]).toContain("42");
  });
});

describe("formatDuration", () => {
  test("formats sub-second as milliseconds", () => {
    expect(formatDuration(500)).toBe("500ms");
    expect(formatDuration(0)).toBe("0ms");
  });

  test("formats minutes and seconds", () => {
    expect(formatDuration(323_000)).toBe("5m 23s");
  });

  test("formats exact hours with no trailing zeros", () => {
    expect(formatDuration(3_600_000)).toBe("1h");
  });
});
