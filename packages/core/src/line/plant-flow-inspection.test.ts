import { expect, test } from "bun:test";
import { AssetModelSchema, MiravoTemplateSchema, PersistedAssetSchema } from "@miravo/shared";
import { createEngine } from "../engine.ts";
import type { MiravoEvents } from "../event-bus.ts";
import { TemplateRegistry } from "../template-registry.ts";
import { validateTemplateModels } from "../template-validation.ts";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const machining = {
  wear_pct_member: "wear",
  drift_mm_per_pct: 0.001,
  process_sigma_mm: 0,
  recipes: [
    { product: "A", nominal_mm: 20, tolerance_mm: 0.05 },
    { product: "B", nominal_mm: 24, tolerance_mm: 0.03 },
  ],
};
const inspection = { gauge_sigma_mm: 0, recheck_mm: 0.005 };
const cut = sourceStage(1, 1, { machining });
const gauge = batchStage("qa", ["qa"], ["src"], { take: 1, emit: 1, cycle_s: 1, inspection });
const pack = batchStage("pack", ["pack"], ["qa"], { take: 1, emit: 1, cycle_s: 1 });
const serials = { pieces_per_lot: 2 };

function plant(wear: Record<string, unknown>, member = "permit", tickIntervalMs = 1000) {
  const model = AssetModelSchema.parse({
    schema_version: "2",
    model: { name: "machine" },
    members: {
      load: { kind: "variable", data_type: "Double", access: "read", default: 1 },
      wear: { kind: "variable", data_type: "Double", access: "read", ...wear },
      permit: { kind: "variable", data_type: "Boolean", access: "read", default: true },
      label: { kind: "variable", data_type: "String", access: "read", default: "ok" },
    },
  });
  const ids = ["src1", "qa", "grid"];
  const template = MiravoTemplateSchema.parse({
    kind: "MiravoTemplate",
    version: "1",
    name: "test",
    areas: [
      {
        name: "area",
        lines: [{ name: "line", assets: ids.map((id) => ({ id, model: "machine" })) }],
      },
    ],
    flows: [
      flow([{ ...cut, cycle_s: 0.45 }, gauge], {
        serials,
        power_available: { asset: "grid", member },
      }),
    ],
    shifts: {
      start: "mon 06:00",
      pattern: [{ days: ["mon"], start: "06:00", end: "07:00", breaks: [] }],
      changeovers: wear["generator"]
        ? [{ station: "src1", every_parts: 3, minutes: 0.001, resets: ["wear"] }]
        : [],
    },
  });
  const engine = createEngine({
    factoryName: "test",
    tickIntervalMs,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel(model);
  return { engine, template, model, ids };
}

for (const [wear, member, reason] of [
  [{ default: 0 }, "missing", /feeder/],
  [{ default: 0 }, "label", /feeder/],
  [{}, "permit", /wear/],
  [{ default: "$param.missing" }, "permit", /wear/],
  [{ default: false }, "permit", /wear/],
  [{ access: "write", default: 0 }, "permit", /wear/],
] as const)
  test(`template and startup reject unreadable ${member} or ${JSON.stringify(wear)}`, () => {
    const { engine, template, model } = plant(wear, member);
    const issues = validateTemplateModels(template, new Map([["machine", model]]), "plant.yaml");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toMatch(reason);
    expect(() => engine.runtime.lines.configure(template)).toThrow(reason);
  });

function runningPlant(wear: Record<string, unknown>, tickIntervalMs = 1000) {
  const { engine, template, ids } = plant(wear, "permit", tickIntervalMs);
  engine.runtime.lines.configure(template);
  for (const assetName of ids) engine.runtime.spawn("machine", 1, { assetName });
  const cuts: MiravoEvents["flow:serial"][] = [];
  engine.bus.on("flow:serial", (e) => {
    if (e.station === "src1") cuts.push(e);
  });
  return { engine, cuts };
}

test("a utility feeder cannot be removed until its dependent flow is unloaded", async () => {
  const { engine } = runningPlant({ default: 0 });
  const remove = () => engine.execute({ type: "removeAsset", assetId: "grid" });
  expect(await remove()).toMatchObject({
    success: false,
    message: expect.stringContaining("plant"),
  });
  expect(engine.runtime.hasAsset("grid")).toBe(true);
  engine.runtime.lines.remove("src1");
  expect((await remove()).success).toBe(true);
});

test("runtime protects an active feeder but restore and reset can replace and clear it", async () => {
  const { engine } = runningPlant({ default: 0 });
  const { runtime, scheduler, bus } = engine;
  expect(() => runtime.remove("grid")).toThrow(/feeder.*plant/);
  expect(runtime.hasAsset("grid")).toBe(true);
  const registry = new TemplateRegistry(runtime, scheduler, bus);
  registry.restoreOver(
    PersistedAssetSchema.parse({
      id: "grid",
      model: "machine",
      browsePath: ["replacement"],
      parameters: {},
      lifecycleStage: "new",
      operatingHours: 0,
      activeFaults: [],
    }),
  );
  expect(runtime.getAsset("grid")?.browsePath).toEqual(["replacement"]);
  scheduler.tick();
  expect(runtime.getAsset("src1")?.members.get("good_count")?.value).toBe(2);
  expect((await engine.execute({ type: "resetFactory" })).success).toBe(true);
  expect(runtime.getAssetCount()).toBe(0);
});

const tool = {
  type: "integrator",
  initial_value: 2,
  gain: 0,
  bias_rate: 60,
  min: 0,
  max: 62,
  wrap: false,
  input: { member: "load" },
};

for (const [limit, expected] of [
  [100, 62],
  [50, 50],
] as const)
  test(`same-step and next-tick wear respect generator bounds and the ${limit}% instrument limit`, () => {
    const { engine, cuts } = runningPlant({
      eu_range: [0, limit],
      generator: { ...tool, initial_value: 120 },
    });
    engine.scheduler.tick();
    engine.scheduler.tick();
    expect(cuts[3]?.history[0]?.machining?.wearPct).toBe(expected);
    const cutter = engine.runtime.getAsset("src1");
    expect(cutter?.members.get("wear")?.value).toBe(expected);
    expect(cutter?.previousProcessValues.get("wear")).toBe(62);
    engine.scheduler.tick();
    expect(cuts[4]?.history[0]?.machining?.wearPct).toBe(expected);
  });

for (const ms of [1000, 500])
  test(`tool change resets generated wear before the next cut at ${ms} ms`, () => {
    const { engine, cuts } = runningPlant({ generator: tool }, ms);
    let resetTime: number | undefined;
    engine.bus.on("tick:complete", ({ delta }) => {
      for (const sample of delta.memberChanged)
        if (sample.assetId === "src1" && sample.memberName === "wear" && sample.value === 2)
          resetTime = sample.timestamp;
    });
    for (let t = 0; t < 2000; t += ms) engine.scheduler.tick();
    expect(cuts[2]?.history[0]?.machining?.wearPct).toBe(62);
    expect(cuts[3]?.history[0]?.machining?.wearPct).toBe(2);
    expect(engine.runtime.getAsset("src1")?.members.get("wear")?.value).toBe(2);
    expect(resetTime).toBeCloseTo(1.35, 8);
  });

function production(sigma = 0) {
  const stages = [cut, { ...gauge, inspection: { ...inspection, gauge_sigma_mm: sigma } }, pack];
  const schedule = [
    { product: "A", lots: 1 },
    { product: "B", lots: 1 },
  ];
  const rig = flowRig([flow(stages, { serials, schedule })]);
  const events: MiravoEvents["flow:serial"][] = [];
  rig.engine.bus.on("flow:serial", (event) => events.push(event));
  return {
    ...rig,
    events,
    wear: (pct: number) => rig.engine.runtime.setMemberValue("src1", "wear", pct),
  };
}

test("missing wear stops only the cutter and resumes the same piece when readings return", () => {
  const rig = production();
  const node = rig.engine.runtime.getAsset("src1");
  let ticks = 0;
  rig.engine.bus.on("tick:complete", () => ticks++);
  rig.ticks(1);
  node?.members.delete("wear");
  rig.ticks(2);
  expect(ticks).toBe(3);
  expect(rig.value("src1", "stop_reason")).toBe("wear_unavailable");
  expect(rig.value("pack", "last_serial_seq")).toBe(1);
  expect(rig.events.filter((e) => e.station === "src1")).toHaveLength(1);
  rig.wear(21);
  rig.ticks(1);
  expect(rig.events.at(-1)).toMatchObject({
    station: "src1",
    serialSeq: 2,
    history: [{ machining: { wearPct: 21 } }],
  });
});

test("wear at cutting follows the piece past tool replacement; only accepted pieces pack", () => {
  const rig = production();
  rig.runTo(1);
  rig.wear(60);
  rig.runTo(2);
  rig.wear(0);
  rig.runTo(3);
  expect(rig.value("qa", "inspection_serial_seq")).toBe(2);
  expect(rig.value("qa", "inspection_measured_mm")).toBe(20.06);
  expect(rig.value("qa", "inspection_rejected")).toBe(1);
  expect(rig.value("qa", "last_serial_seq")).toBe(1);
  rig.runTo(6);
  const results = rig.events.filter((e) => e.station === "qa");
  expect(results[1]?.history[0]?.machining).toMatchObject({ wearPct: 60, wearMember: "wear" });
  expect(results[1]?.history[1]).toMatchObject({
    disposition: "scrap",
    handedOff: null,
    inspection: {
      unit: "mm",
      lower: 19.95,
      upper: 20.05,
      readings: [{ attempt: 1, measured: 20.06, decision: "reject" }],
    },
  });
  expect(results[2]?.history[1]?.inspection?.readings[0]?.measured).toBe(24);
  expect(rig.events.filter((e) => e.station === "pack").map((e) => e.serialSeq)).toEqual([1, 3, 4]);
});

test("matched lots return to the healthy distribution after replacing the worn tool", () => {
  const rig = production(0.001);
  rig.runTo(40);
  rig.wear(70);
  rig.runTo(80);
  rig.wear(0);
  rig.runTo(121);
  const results = rig.events.filter((e) => e.station === "qa");
  for (const offset of [0, 40, 80]) {
    const cohort = results.slice(offset, offset + 40);
    expect(cohort.filter((e) => e.disposition === "scrap")).toHaveLength(offset === 40 ? 40 : 0);
    const alpha = cohort.filter((e) => e.productCode === "A");
    expect(alpha).toHaveLength(20);
    const mean =
      alpha.reduce((sum, e) => sum + Number(e.history[1]?.inspection?.readings[0]?.measured), 0) /
      alpha.length;
    expect(mean).toBeCloseTo(offset === 40 ? 20.07 : 20, 2);
  }
});

test("a borderline reject occupies the gauge for one repeat without another input or handoff", () => {
  const rig = production();
  rig.wear(52);
  rig.runTo(2);
  expect(rig.value("qa", "serial_seq")).toBe(1);
  expect(rig.value("qa", "scrap_count")).toBe(0);
  rig.runTo(3);
  const results = rig.events.filter((e) => e.station === "qa");
  expect(results).toHaveLength(1);
  expect(results[0]?.serialId).toBe(rig.events[0]?.serialId);
  expect(results[0]?.history[1]?.inspection?.readings).toEqual([
    { attempt: 1, time: 2, measured: 20.052, decision: "recheck" },
    { attempt: 2, time: 3, measured: 20.052, decision: "reject" },
  ]);
  expect(rig.value("qa", "scrap_count")).toBe(1);
  expect(rig.value("qa", "serial_seq")).toBe(2);
  expect(rig.value("pack", "serial_seq")).toBe(0);
});

test("audit can discover a shipped escape without changing or exposing inspection evidence", () => {
  const rig = production(0.004);
  rig.wear(51);
  rig.runTo(100);
  const shipped = rig.events.find((e) => e.station === "pack" && e.productCode === "A");
  expect(shipped?.trueDimensionMm).toBe(20.051);
  const inspection = shipped?.history[1]?.inspection;
  expect(inspection?.readings.at(-1)?.measured).toBeLessThanOrEqual(20.05);
  expect(inspection?.readings.at(-1)?.decision).toBe("accept");
  expect(JSON.stringify(shipped)).not.toContain("trueDimensionMm");
  expect(String(rig.value("pack", "last_serial_history"))).not.toContain("trueDimensionMm");
});

test("inspection rejects untracked, reversed, incomplete or unreadable machining inputs", () => {
  expect(() => flowRig([flow([cut, gauge])])).toThrow(/serials/);
  expect(() =>
    flowRig([
      flow([sourceStage(1, 1, { inspection }), { ...pack, from: ["src"], machining }], { serials }),
    ]),
  ).toThrow(/upstream/);
  for (const [override, message] of [
    [{ recipes: machining.recipes.slice(0, 1) }, /one recipe per product/],
    [{ wear_pct_member: "label" }, /numeric member/],
  ] as const) {
    const source = { ...cut, machining: { ...machining, ...override } };
    expect(() => flowRig([flow([source, gauge], { serials })])).toThrow(message);
  }
});
