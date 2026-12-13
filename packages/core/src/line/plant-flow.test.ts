import { expect, test } from "bun:test";
import { flow, flowRig } from "./plant-flow-fixture.ts";

const mainFlow = () =>
  flow(
    [
      {
        id: "src",
        mode: "batch",
        stations: ["src1"],
        cycle_s: 100,
        cycle_cv: 0,
        emit: 10,
        unit: "kg",
      },
      {
        id: "coat",
        mode: "batch",
        stations: ["coat1"],
        from: ["src"],
        buffer: { capacity: 40 },
        cycle_s: 200,
        cycle_cv: 0,
        take: 10,
        emit: 2,
        unit: "roll",
      },
      {
        id: "cure",
        mode: "hold",
        stations: ["cure1"],
        from: ["coat"],
        buffer: { capacity: 10 },
        dwell_s: 1000,
        capacity: 6,
        unit: "roll",
      },
      {
        id: "cut",
        mode: "rate",
        stations: ["cut1"],
        from: ["cure"],
        buffer: { capacity: 10 },
        rate_per_min: 30,
        take: 1,
        emit: 5,
        unit: "patch",
      },
      {
        id: "pack",
        mode: "batch",
        stations: ["pack1"],
        from: ["cut"],
        buffer: { capacity: 20 },
        cycle_s: 4,
        cycle_cv: 0,
        take: 5,
        emit: 1,
        unit: "pouch",
      },
    ],
    {
      schedule: [
        { product: "A", lots: 2 },
        { product: "B", lots: 1 },
      ],
    },
  );

test("lot identity follows material source to pack, FIFO, with ids built from the product prefix", () => {
  const rig = flowRig([mainFlow()]);
  const stations = ["src1", "coat1", "cure1", "cut1", "pack1"];
  const firstSeen = new Map<string, Map<string, number>>(stations.map((s) => [s, new Map()]));
  rig.runTo(30000, 5, () => {
    for (const id of stations) {
      const lot = String(rig.value(id, "lot_id"));
      if (lot && !firstSeen.get(id)?.has(lot)) firstSeen.get(id)?.set(lot, rig.now());
    }
  });
  const atPack = [...(firstSeen.get("pack1")?.keys() ?? [])];
  expect(atPack.length).toBeGreaterThan(5);
  expect(atPack.slice(0, 6)).toEqual([
    "AL-000001",
    "AL-000002",
    "BE-000003",
    "AL-000004",
    "AL-000005",
    "BE-000006",
  ]);
  for (const lot of atPack)
    for (let i = 1; i < stations.length; i++) {
      const upstream = firstSeen.get(stations[i - 1] ?? "")?.get(lot);
      const here = firstSeen.get(stations[i] ?? "")?.get(lot);
      expect(upstream).toBeDefined();
      expect(here).toBeGreaterThanOrEqual(upstream ?? Infinity);
    }
  for (const id of stations) {
    const order = [...(firstSeen.get(id)?.keys() ?? [])].map((l) => Number(l.slice(-6)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  }
  expect(rig.value("cure1", "product_code")).toMatch(/^[AB]$/);
});

test("the cutter emits whole patches at its rate and the packer makes pouches of five", () => {
  const rig = flowRig([mainFlow()]);
  rig.runTo(6000, 10);
  const cut = Number(rig.value("cut1", "good_count"));
  const pouches = Number(rig.value("pack1", "good_count"));
  const waiting = rig.engine.runtime.lines.summary()[0]?.buffers[3]?.level ?? -1;
  expect(cut).toBeGreaterThan(100);
  expect(Number.isInteger(cut)).toBe(true);
  expect(pouches * 5 + waiting).toBeLessThanOrEqual(cut);
  expect(pouches * 5 + waiting).toBeGreaterThanOrEqual(cut - 5);
  expect(Number(rig.value("cut1", "ideal_cycle_time"))).toBe(2);
});

test("flow stations publish lot, hold and release members on top of production members", () => {
  const rig = flowRig([
    flow([
      {
        id: "src",
        mode: "batch",
        stations: ["s1"],
        cycle_s: 10,
        cycle_cv: 0,
        emit: 10,
        unit: "kg",
      },
      {
        id: "room",
        mode: "hold",
        stations: ["r1"],
        from: ["src"],
        buffer: { capacity: 50 },
        dwell_s: 100,
        capacity: 50,
        unit: "kg",
      },
      {
        id: "lab",
        mode: "batch",
        stations: ["l1"],
        from: ["room"],
        buffer: { capacity: 50 },
        cycle_s: 5,
        cycle_cv: 0,
        take: 10,
        emit: 10,
        unit: "kg",
        release: { after_stage: "room", tests: 3, fail_rate: 0, review_s: 10 },
      },
    ]),
  ]);
  const names = (id: string) => [
    ...(rig.engine.runtime.getAssets().get(id)?.memberDefs.keys() ?? []),
  ];
  for (const member of [
    "state",
    "good_count",
    "lot_id",
    "lot_seq",
    "product_code",
    "product_id",
    "lot_count",
  ]) {
    expect(names("s1")).toContain(member);
    expect(names("r1")).toContain(member);
    expect(names("l1")).toContain(member);
  }
  expect(names("r1")).toContain("lots_held");
  expect(names("s1")).not.toContain("lots_held");
  expect(names("l1")).toContain("qa_status");
  expect(names("r1")).not.toContain("qa_status");
  expect(rig.engine.runtime.lines.isStation("l1")).toBe(true);
  expect(rig.engine.runtime.lines.stationLine("l1")).toBe("plant");
  const state = rig.engine.getState();
  const production = (id: string) => state.assets.find((a) => a.id === id)?.production ?? {};
  expect(Object.keys(production("r1"))).toContain("next_release_h");
  expect(Object.keys(production("l1"))).toContain("lab_tests_total");
  expect(Object.keys(production("s1"))).not.toContain("qa_status");
  expect(state.lines?.[0]?.line).toBe("plant");
});

test("reset re-seeds holds relative to the current simulated time", () => {
  const seeded = flow([
    { id: "src", mode: "batch", stations: ["s1"], cycle_s: 10, cycle_cv: 0, emit: 10, unit: "kg" },
    {
      id: "room",
      mode: "hold",
      stations: ["r1"],
      from: ["src"],
      buffer: { capacity: 50 },
      dwell_s: 1000,
      capacity: 50,
      unit: "kg",
      seed: { lots: 2, units_per_lot: 10 },
    },
  ]);
  const rig = flowRig([seeded]);
  rig.runTo(5000, 50);
  rig.engine.runtime.lines.reset();
  expect(rig.value("r1", "lots_held")).toBe(2);
  expect(rig.value("r1", "next_release_h")).toBeCloseTo(500 / 3600, 6);
  expect(rig.value("r1", "oldest_lot_age_h")).toBeCloseTo(500 / 3600, 6);
  rig.engine.runtime.lines.reset(true);
  expect(rig.engine.runtime.lines.flowLots("plant")).toEqual([]);
});

test("a derate fault slows a batch station and a stop fault freezes its cycle", () => {
  const rig = flowRig([
    flow([
      { id: "src", mode: "batch", stations: ["s1"], cycle_s: 10, cycle_cv: 0, emit: 1, unit: "kg" },
      {
        id: "end",
        mode: "batch",
        stations: ["e1"],
        from: ["src"],
        buffer: { capacity: 1000 },
        cycle_s: 10,
        cycle_cv: 0,
        unit: "kg",
      },
    ]),
  ]);
  rig.runTo(100, 5);
  expect(rig.value("s1", "good_count")).toBe(10);
  rig.engine.runtime.triggerFault("s1", "slow");
  rig.runTo(200, 5);
  expect(rig.value("s1", "good_count")).toBe(15);
  rig.engine.runtime.clearFault("s1", "slow");
  rig.engine.runtime.triggerFault("s1", "stop");
  rig.runTo(300, 5);
  expect(rig.value("s1", "good_count")).toBe(15);
  expect(rig.value("s1", "state_label")).toBe("down_unplanned");
  expect(rig.value("s1", "stop_reason")).toBe("stop");
  expect(rig.value("s1", "time_down_unplanned_s")).toBe(100);
});

test("flows the schema accepts but the runtime cannot run are refused with a fix", () => {
  const src = { id: "src", mode: "batch", stations: ["s1"], cycle_s: 10, emit: 10, unit: "kg" };
  const next = (extra: Record<string, unknown>) => ({
    id: "next",
    mode: "batch",
    stations: ["n1"],
    from: ["src"],
    buffer: { capacity: 50 },
    cycle_s: 10,
    take: 10,
    emit: 10,
    unit: "kg",
    ...extra,
  });
  expect(() => flowRig([flow([src, next({ buffer: { capacity: 5 } })])])).toThrow(
    /less than one cycle/,
  );
  expect(() => flowRig([flow([src, next({ products: ["B"] })])])).toThrow(/accepts product 'A'/);
  expect(() =>
    flowRig([
      flow([src, next({ release: { after_stage: "next", tests: 1, fail_rate: 0, review_s: 5 } })]),
    ]),
  ).toThrow(/does not feed it/);
  expect(() =>
    flowRig([
      flow([
        { id: "src", mode: "hold", stations: ["s1"], dwell_s: 5, capacity: 5, unit: "kg" },
        next({}),
      ]),
    ]),
  ).toThrow(/cannot be a hold/);
});
