import { describe, expect, test } from "bun:test";
import type { MiravoTemplate } from "@miravo/shared";
import { computeProtocolCoverage, coverageNote } from "./protocol-coverage.ts";

function template(lineScope?: readonly string[]): MiravoTemplate {
  return {
    areas: [
      {
        name: "plant",
        lines: [
          { name: "a", assets: [{ model: "pump", count: 3 }] },
          {
            name: "b",
            ...(lineScope ? { protocol_scope: lineScope } : {}),
            assets: [{ model: "tank", count: 2 }],
          },
        ],
      },
    ],
  } as unknown as MiravoTemplate;
}

describe("computeProtocolCoverage", () => {
  test("counts assets per protocol with scope narrowed on one line", () => {
    const coverage = computeProtocolCoverage(template(["opcua"]), ["mqtt", "opcua"]);

    expect(coverage.mqtt).toEqual({ assets: 3, total: 5 });
    expect(coverage.opcua).toEqual({ assets: 5, total: 5 });
    expect(coverageNote(coverage.mqtt)).toBe("3 of 5 assets");
  });

  test("unscoped template covers every asset and prints no note", () => {
    const coverage = computeProtocolCoverage(template(), ["mqtt", "opcua", "modbus"]);

    expect(coverage.modbus).toEqual({ assets: 5, total: 5 });
    expect(coverageNote(coverage.modbus)).toBe("");
  });
});
