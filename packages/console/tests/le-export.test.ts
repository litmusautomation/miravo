import { describe, expect, test } from "bun:test";
import type { ManifestTag } from "../src/lib/le-export";
import { generateLeCsv } from "../src/lib/le-export";

function parseRow(csv: string): string[] {
  const [, row] = csv.trim().split("\n");
  if (!row) return [];

  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < row.length; index++) {
    const char = row[index];
    const next = row[index + 1];
    if (char === '"' && next === '"') {
      current += '"';
      index++;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "," && !inQuotes) {
      values.push(current);
      current = "";
      continue;
    }
    current += char;
  }

  values.push(current);
  return values;
}

describe("generateLeCsv", () => {
  test("uses scalar LE Modbus count for multi-register values", () => {
    const tags: ManifestTag[] = [
      {
        asset: "tank-001",
        browsePath: "area/line/tank-001/level_percent",
        member: "level_percent",
        model: "storage-tank",
        dataType: "Float",
        unit: "%",
        access: "read",
        kind: "variable",
        protocols: {
          modbus: {
            address: 10,
            count: 2,
            registerType: "float32",
          },
        },
      },
    ];

    const row = parseRow(generateLeCsv(tags, "tank-001", ["modbus"]));

    expect(row[6]).toBe("float32");
    expect(row[14]).toBe("10");
    expect(row[15]).toBe("1");
  });

  test("addresses S7 BOOL members as DB(bit) byte * 10 with a DB column", () => {
    const tags: ManifestTag[] = [
      {
        asset: "mixer-001",
        browsePath: "area/line/mixer-001",
        member: "running",
        model: "mixer",
        dataType: "Boolean",
        access: "readwrite",
        kind: "variable",
        protocols: { s7: { dbNumber: 3, byteOffset: 12, address: "DB3,X12.0" } },
      },
    ];

    const row = parseRow(generateLeCsv(tags, "mixer-001", ["s7"]));

    expect(row.slice(2, 7)).toEqual(["Siemens S7", "DB(bit)", "running", "", "bool"]);
    expect(row.slice(13)).toEqual(["3", "120", "1", "1.0000000000", ""]);
  });
});
