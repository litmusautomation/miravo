import { describe, expect, test } from "bun:test";
import type { ModelSchema } from "@miravo/shared";
import { summarizeTemplateLive, withSnapshotValues } from "../src/lib/template-live";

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
        "Transfer",
        [
          ["p1", "running", "773 rpm"],
          ["p2", "stopped", null],
        ],
      ],
      ["Utilities", [["p3", "fault", null]]],
    ]);
  });

  test("Detroit Live keeps standby, waiting, quality warnings and unknown readings distinct from stops", () => {
    const assets = [
      asset("rough", ["wear"]),
      asset("finish"),
      asset("pack"),
      asset("pump"),
      { ...asset("generator"), model: "standby-generator" },
      asset("drive", ["trip"]),
    ];
    const live = summarizeTemplateLive({
      templateId: "acme-detroit",
      assetIds: assets.map((a) => a.id),
      assets,
      schemas,
      assetDetails: [
        {
          id: "rough",
          controls: {
            members: [],
            methods: [],
            faults: [{ name: "wear", productionEffect: { scrap: 0.05 }, effects: {} }],
          },
        },
      ],
      lines: [
        {
          line: "detroit",
          stations: [
            { id: "rough", state: "running", good: 6, scrap: 1 },
            { id: "finish", state: "down_unplanned", good: 5, scrap: 0 },
            { id: "pack", state: "blocked", good: 3, scrap: 0 },
          ],
          buffers: [],
        },
      ],
      memberValues: values({ generator: { running: 0, run_command: 0, available: 1 } }),
    });
    expect(live.areas[0]?.rows.map((r) => [r.state, r.tone])).toEqual([
      ["running · wear", "live"],
      ["down unplanned", "idle"],
      ["blocked", "idle"],
      ["unknown", "off"],
      ["standby", "off"],
      ["fault", "fault"],
    ]);
    expect(live.kpis).toEqual([
      { label: "Running", value: "1" },
      { label: "Waiting", value: "1" },
      { label: "Stopped", value: "1" },
      { label: "Standby", value: "1" },
      { label: "Faulted", value: "1" },
      { label: "Unknown", value: "1" },
      { label: "Shipped", value: "3" },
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

  test("a plant flow line shows shipped, stopped and faulted, with no yield across its unlike units", () => {
    const live = summarizeTemplateLive({
      assetIds: ["cutter", "dock"],
      assets: [asset("cutter"), asset("dock")],
      lines: [
        {
          line: "patch",
          stations: [
            { id: "cutter", state: "running", good: 900, scrap: 57 },
            { id: "dock", state: "off_shift", good: 237, scrap: 0 },
          ],
          buffers: [],
        },
      ],
      memberValues: values({ cutter: { lot_id: "KP-000001" }, dock: { lot_id: "" } }),
      schemas,
    });
    expect(live.kpis).toEqual([
      { label: "Shipped", value: "237" },
      { label: "Stopped", value: "1" },
      { label: "Faulted", value: "0" },
    ]);
  });

  test("areas whose ids format to the same title stay separate", () => {
    const live = summarizeTemplateLive({
      assetIds: ["p1", "p2"],
      assets: [asset("p1", [], "building-services"), asset("p2", [], "building_services")],
      lines: [],
      memberValues: values({}),
      schemas,
    });
    expect(live.areas.map((a) => [a.name, a.rows.map((r) => r.id)])).toEqual([
      ["Building Services", ["p1"]],
      ["Building Services", ["p2"]],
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

  test("a flow-line station stopped by a command counts as stopped, not online", () => {
    const live = summarizeTemplateLive({
      assetIds: ["a", "b"],
      assets: [asset("a"), asset("b")],
      lines: [],
      memberValues: values({ a: { availability_state: "down_planned" }, b: { run_command: 1 } }),
      schemas,
    });
    expect(live.kpis.slice(0, 2)).toEqual([
      { label: "Online", value: "1" },
      { label: "Stopped", value: "1" },
    ]);
  });

  test("rows are named by the display name, else the asset's own segment without the template prefix", () => {
    const live = summarizeTemplateLive({
      assetIds: ["kestrel-pump-001", "kestrel-pump-002"],
      assets: [
        {
          ...asset("kestrel-pump-001"),
          browsePath: ["acme", "plant", "transfer", "line-1", "pump-001"],
        },
        {
          ...asset("kestrel-pump-002"),
          browsePath: ["acme", "plant", "transfer", "line-1", "pump-002"],
        },
      ],
      lines: [],
      memberValues: values({}),
      names: new Map([["kestrel-pump-002", "Feed pump"]]),
      schemas,
    });
    expect(live.areas[0]?.rows.map((r) => r.name)).toEqual(["Pump 001", "Feed pump"]);
  });
});

describe("withSnapshotValues", () => {
  test("keeps snapshot values the tick deltas never touched, and lets deltas win", () => {
    const merged = withSnapshotValues(values({ p1: { run_command: 1 } }), [
      {
        id: "p1",
        members: [
          {
            name: "availability_state",
            value: "stopped",
            quality: "good",
            unit: null,
            kind: "variable",
            dataType: "String",
          },
          {
            name: "run_command",
            value: 0,
            quality: "good",
            unit: null,
            kind: "variable",
            dataType: "Boolean",
          },
        ],
      },
    ]);
    expect(merged.get("p1")?.get("availability_state")?.value).toBe("stopped");
    expect(merged.get("p1")?.get("run_command")?.value).toBe(1);
  });
});
