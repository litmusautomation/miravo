import { describe, expect, test } from "bun:test";
import { pipesSvg } from "../src/floor/geometry/pipes";
import { kitFor } from "../src/floor/kit/kit";
import { resolveSmartFactoryIds } from "../src/floor/layouts/smart-factory/assets";
import { BENCH, P, PIPE_LAYOUT } from "../src/floor/layouts/smart-factory/scene";
import { createSteps } from "../src/floor/runtime/movers";
import { assetStatus, faultControlsOf, qualityFaultsOf } from "../src/floor/runtime/status";
import { FakeFeed } from "./floor-fakes";

describe("asset status", () => {
  const feed = new FakeFeed();

  test("an availability basis reads the model's availability_state: stopped is dark, filling is green", () => {
    feed.texts.set("pump-a/availability_state", "stopped");
    feed.texts.set("tank-a/availability_state", "filling");
    expect(assetStatus(feed, "pump-a", "availability")).toEqual(["stopped", ""]);
    expect(assetStatus(feed, "tank-a", "availability")).toEqual(["filling", "g"]);
  });

  test("the run-command basis ignores availability: an unloaded unit still reads as running", () => {
    feed.texts.set("comp-a/availability_state", "stopped");
    expect(assetStatus(feed, "comp-a", "run_command")).toEqual(["running", "g"]);
    feed.members.set("comp-a/run_command", 0);
    expect(assetStatus(feed, "comp-a", "run_command")).toEqual(["stopped", ""]);
  });

  test("an active fault outranks every other state", () => {
    feed.texts.set("pump-b/availability_state", "running");
    feed.faultList.set("pump-b", ["cavitation"]);
    expect(assetStatus(feed, "pump-b", "availability")).toEqual(["fault", "r"]);
    expect(assetStatus(feed, "pump-b", "run_command")).toEqual(["fault", "r"]);
  });

  test("a flow station shows its production state, amber while it waits", () => {
    feed.set("cell-a", { state: "starved" });
    expect(assetStatus(feed, "cell-a", "run_command")).toEqual(["starved", "a"]);
    feed.set("cell-a", { state: "running" });
    expect(assetStatus(feed, "cell-a", "run_command")).toEqual(["running", "g"]);
  });

  test("a scrap or derate fault keeps a station's real state and adds a quality warning; a trip turns it red", () => {
    feed.set("cutter", { state: "running" });
    feed.faultList.set("cutter", ["die_wear"]);
    feed.qualityList.set("cutter", ["die_wear"]);
    expect(assetStatus(feed, "cutter", "availability")).toEqual(["running", "g", ["die_wear"]]);
    feed.faultList.set("cutter", ["die_wear", "web_break"]);
    expect(assetStatus(feed, "cutter", "availability")).toEqual(["fault", "r", ["die_wear"]]);
  });

  test("only faults whose production effect is scrap or derate count as quality faults", () => {
    const faults = [
      { name: "die_wear", productionEffect: { scrap: 0.05 }, effects: {} },
      { name: "slow_feed", productionEffect: { derate: 0.8 }, effects: {} },
      { name: "web_break", productionEffect: "stop" as const, effects: {} },
      { name: "sensor_drift", effects: {} },
    ];
    const active = ["die_wear", "slow_feed", "web_break", "sensor_drift", "unknown"];
    expect(qualityFaultsOf(active, faults)).toEqual(["die_wear", "slow_feed"]);
  });

  test("a scrap fault is known as quality from the connect snapshot, before the asset detail loads", () => {
    const controls = {
      members: [],
      methods: [],
      faults: [{ name: "die_wear", productionEffect: { scrap: 0.05 }, effects: {} }],
    };
    const known = faultControlsOf("cutter", [{ id: "cutter", controls }], undefined);
    expect(qualityFaultsOf(["die_wear"], known)).toEqual(["die_wear"]);
    expect(faultControlsOf("cutter", [], controls.faults)).toBe(controls.faults);
  });

  test("an asset without station state keeps its alarm for a quality fault", () => {
    feed.texts.set("coater/availability_state", "running");
    feed.faultList.set("coater", ["coat_weight_drift"]);
    feed.qualityList.set("coater", ["coat_weight_drift"]);
    expect(assetStatus(feed, "coater", "availability")).toEqual(["fault", "r"]);
  });
});

describe("smart factory resolution", () => {
  const stations = ["a", "r1", "b", "c", "d", "r2"].map((id) => ({
    id,
    state: "running",
    good: 0,
    scrap: 0,
  }));
  const line = { line: "production/machining", stations, buffers: [] };
  const assets = [
    { id: "a", model: "cnc-spindle" },
    { id: "r1", model: "industrial-robot" },
    { id: "b", model: "belt-conveyor" },
    { id: "c", model: "hydraulic-press" },
    { id: "d", model: "inspection-marker" },
    { id: "r2", model: "industrial-robot" },
    { id: "ch", model: "industrial-chiller" },
    { id: "co", model: "air-compressor" },
    { id: "receiver", model: "compressed-air-system" },
    { id: "pu", model: "centrifugal-pump" },
    { id: "am", model: "industrial-robot" },
  ];
  const template = { assetIds: assets.map((a) => a.id) };

  test("waits for the flow line before it can bind", () => {
    expect(resolveSmartFactoryIds({ template, assets, line: undefined })).toEqual({
      status: "pending",
    });
  });

  test("binds stations by line position and utilities by model", () => {
    expect(resolveSmartFactoryIds({ template, assets, line })).toEqual({
      status: "ready",
      ids: {
        cnc: "a",
        robot: "r1",
        wash: "b",
        press: "c",
        test: "d",
        packer: "r2",
        chiller: "ch",
        comp: "co",
        receiver: "receiver",
        pump: "pu",
        amr: "am",
      },
    });
  });

  test("a station that runs another model is a mismatch, not a guess", () => {
    const wrong = assets.map((a) => (a.id === "c" ? { ...a, model: "belt-conveyor" } : a));
    expect(resolveSmartFactoryIds({ template, assets: wrong, line })).toEqual({
      status: "mismatch",
    });
  });

  test("a missing utility is a mismatch", () => {
    const bare = assets.filter((a) => a.model !== "centrifugal-pump");
    expect(resolveSmartFactoryIds({ template, assets: bare, line })).toEqual({
      status: "mismatch",
    });
  });

  test("a second unit of a utility is a mismatch, not a silent pick", () => {
    const doubled = [...assets, { id: "aa", model: "air-compressor" }];
    const owned = { assetIds: doubled.map((a) => a.id) };
    expect(resolveSmartFactoryIds({ template: owned, assets: doubled, line })).toEqual({
      status: "mismatch",
    });
  });
});

describe("pipe depth", () => {
  const K = kitFor(P);
  const legacy = pipesSvg(K, PIPE_LAYOUT, BENCH.y);

  test("a bench y is the same as the equivalent layer test and glide selector", () => {
    const flowFromY = PIPE_LAYOUT.flowFromY ?? Number.NEGATIVE_INFINITY;
    const aloftBeforeY = PIPE_LAYOUT.flowAloftBeforeY ?? Number.NEGATIVE_INFINITY;
    const explicit = pipesSvg(K, PIPE_LAYOUT, {
      layer: (at) => (at[1] >= BENCH.y ? 1 : 0),
      glide: (p) => p[1] > flowFromY && p[1] < BENCH.y - 2 && (p[2] < 3 || p[1] < aloftBeforeY),
    });
    expect(explicit.off).toBe(legacy.off);
    expect(explicit.layers[1]).toBe(legacy.on);
    expect(explicit.flows).toEqual(legacy.flows);
  });

  test("the layer test alone decides which draw slot a piece lands in", () => {
    const one = pipesSvg(K, PIPE_LAYOUT, { layer: () => 0, glide: () => false });
    expect(legacy.on.length).toBeGreaterThan(0);
    expect(one.layers).toHaveLength(1);
    expect(one.flows.every((fl) => fl.path.length === 0)).toBe(true);
    const three = pipesSvg(K, PIPE_LAYOUT, {
      layer: (at) => (at[1] < -150 ? 0 : at[1] < -60 ? 1 : 2),
      glide: () => true,
    });
    expect(three.layers).toHaveLength(3);
    expect(three.layers.every((l) => l.length > 0)).toBe(true);
  });

  test("a pipe crossing a slot boundary breaks there: no piece straddles two slots", () => {
    const layout = {
      z: 10,
      posts: [],
      routes: [
        {
          id: "run",
          medium: "water",
          r: 2,
          pts: [
            [-100, 0, 10],
            [100, 0, 10],
          ] as const,
        },
      ],
    };
    const [flow] = pipesSvg(K, layout, {
      layer: (at) => (at[0] < 0 ? 0 : 1),
      glide: () => true,
    }).flows;
    const slots = flow?.slots ?? [];
    expect(new Set(slots.map(([, slot]) => slot))).toEqual(new Set([0, 1]));
    slots.forEach(([to, slot], i) => {
      const from = i ? (slots[i - 1]?.[0] ?? 0) : 0;
      if (slot === 0) expect(to).toBeLessThanOrEqual(100.01);
      else expect(from).toBeGreaterThanOrEqual(99.99);
    });
  });

  test("a return route's flow runs against its drawn direction", () => {
    expect(legacy.flows.filter((fl) => fl.reverse).map((fl) => fl.id)).toEqual(["return"]);
  });
});

describe("unit steps", () => {
  test("the first reading only seeds: a floor opened mid-run sends nothing", () => {
    const steps = createSteps(3);
    expect(steps.take("coater", 37)).toBe(0);
    expect(steps.take("coater", 38)).toBe(1);
  });

  test("a burst at high sim speed is capped, never piled up", () => {
    const steps = createSteps(2);
    steps.take("case", 10);
    expect(steps.take("case", 19)).toBe(2);
  });

  test("a kg counter sends one tote per whole batch crossed", () => {
    const steps = createSteps(2);
    steps.take("booth", 350, 400);
    expect(steps.take("booth", 790, 400)).toBe(1);
    expect(steps.take("booth", 799, 400)).toBe(0);
  });

  test("a counter that resets (new run) sends nothing", () => {
    const steps = createSteps(3);
    steps.take("dock", 40);
    expect(steps.take("dock", 2)).toBe(0);
    expect(steps.take("dock", 3)).toBe(1);
  });
});
