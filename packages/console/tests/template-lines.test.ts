import { describe, expect, test } from "bun:test";
import { templateLineSummaries } from "../src/lib/template-lines.ts";
import type { LineSummary } from "../src/stores/engine-store.ts";

function line(id: string, stations: Array<[string, string]>): LineSummary {
  return {
    line: id,
    stations: stations.map(([sid, state]) => ({ id: sid, state, good: 0, scrap: 0 })),
    buffers: [],
  };
}

describe("templateLineSummaries", () => {
  test("two templates sharing production/machining each get their own line", () => {
    const lines = [
      line("production/machining", [
        ["a-cnc-001", "running"],
        ["a-cnc-002", "running"],
        ["a-cnc-003", "starved"],
      ]),
      line("production/machining", [["b-cnc-001", "down_unplanned"]]),
    ];
    const a = templateLineSummaries({ assetIds: ["a-cnc-001", "a-cnc-002", "a-cnc-003"] }, lines);
    const b = templateLineSummaries({ assetIds: ["b-cnc-001"] }, lines);
    expect(a.get("production/machining")?.stations.map((s) => s.id)).toEqual([
      "a-cnc-001",
      "a-cnc-002",
      "a-cnc-003",
    ]);
    expect(b.get("production/machining")?.stations).toHaveLength(1);
    expect(b.get("production/machining")?.stations[0]?.state).toBe("down_unplanned");
  });

  test("lines owned by no asset of the template are left out", () => {
    const lines = [line("x/y", [["z-1", "running"]])];
    expect(templateLineSummaries({ assetIds: ["other"] }, lines).size).toBe(0);
  });
});
