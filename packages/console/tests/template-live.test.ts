import { describe, expect, test } from "bun:test";
import type { ModelSchema } from "@miravo/shared";
import { summarizeTemplateLive } from "../src/lib/template-live";

const pump = {
  name: "pump",
  description: null,
  parameters: {},
  members: {
    speed_feedback: {
      kind: "variable",
      dataType: "Double",
      access: "read",
      unit: "rpm",
      euRange: [0, 3600],
      default: 0,
    },
  },
} as unknown as ModelSchema;

const asset = (id: string, faults: string[] = [], area = "transfer") => ({
  id,
  model: "pump",
  browsePath: ["acme", "plant", area, "line-1", id],
  activeFaults: faults,
});
const values = (rows: Record<string, Record<string, number | string>>) =>
  new Map(
    Object.entries(rows).map(([id, m]) => [
      id,
      new Map(Object.entries(m).map(([k, value]) => [k, { value }])),
    ]),
  );
const schemas = new Map([["pump", pump]]);

describe("summarizeTemplateLive", () => {
  test("without a flow line it counts online, stopped and faulted, and keeps rows in their area", () => {
    const live = summarizeTemplateLive({
      assetIds: ["p1", "p2", "p3"],
      assets: [asset("p1"), asset("p2"), asset("p3", ["seal_leak"], "utilities"), asset("other")],
      lines: [],
      memberValues: values({
        p1: { run_command: 1, speed_feedback: 773.4 },
        p2: { run_command: 0 },
      }),
      schemas,
    });
    expect(live.kpis).toEqual([
      { label: "Online", value: "1" },
      { label: "Stopped", value: "1" },
      { label: "Faulted", value: "1" },
    ]);
    expect(live.areas.map((a) => [a.name, a.rows.map((r) => [r.id, r.state, r.reading])])).toEqual([
      [
        "transfer",
        [
          ["p1", "running", "773 rpm"],
          ["p2", "stopped", null],
        ],
      ],
      ["utilities", [["p3", "fault", null]]],
    ]);
  });

  test("a flow line reports shipped and yield from its last station and takes station states", () => {
    const live = summarizeTemplateLive({
      assetIds: ["a", "b"],
      assets: [asset("a"), asset("b")],
      lines: [
        {
          line: "line-1",
          stations: [
            { id: "a", state: "running", good: 95, scrap: 3 },
            { id: "b", state: "down_planned", good: 90, scrap: 2 },
          ],
          buffers: [],
        },
      ],
      memberValues: values({}),
      schemas,
    });
    expect(live.kpis).toEqual([
      { label: "Shipped", value: "90" },
      { label: "Yield", value: "94.7%" },
      { label: "Faulted", value: "0" },
    ]);
    expect(live.areas[0]?.rows.map((r) => [r.state, r.tone])).toEqual([
      ["running", "live"],
      ["down planned", "off"],
    ]);
  });

  test("availability_state wins over run_command, and a fault wins over both", () => {
    const live = summarizeTemplateLive({
      assetIds: ["p1", "p2"],
      assets: [asset("p1"), asset("p2", ["x"])],
      lines: [],
      memberValues: values({
        p1: { availability_state: "filling", run_command: 0 },
        p2: { availability_state: "running" },
      }),
      schemas,
    });
    expect(live.areas[0]?.rows.map((r) => r.state)).toEqual(["filling", "fault"]);
  });
});
