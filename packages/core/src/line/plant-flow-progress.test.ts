import { expect, test } from "bun:test";
import { flow, flowRig } from "./plant-flow-fixture.ts";

const num = (v: unknown): number => {
  if (typeof v !== "number") throw new Error(`expected a number, got ${String(v)}`);
  return v;
};

const sink = (units: number) => ({
  id: "sink",
  mode: "batch",
  stations: ["sink1"],
  from: ["src"],
  buffer: { capacity: 1000 },
  cycle_s: 1,
  take: units,
  emit: units,
  unit: "rack",
});

const source = (extra: Record<string, unknown> = {}) => ({
  id: "src",
  mode: "batch",
  stations: ["src1"],
  cycle_s: 100,
  cycle_cv: 0.2,
  emit: 4,
  unit: "rack",
  ...extra,
});

test("a batch station publishes the elapsed share of its real cycle and that cycle's length, through a stop", () => {
  const rig = flowRig([flow([source(), sink(4)])]);
  const samples: { t: number; progress: number; length: number; state: unknown }[] = [];
  rig.runTo(40, 1);
  rig.engine.runtime.setMemberValue("src1", "run_command", false);
  rig.runTo(70, 1, () =>
    samples.push({
      t: rig.now(),
      progress: num(rig.value("src1", "cycle_progress")),
      length: num(rig.value("src1", "cycle_length_s")),
      state: rig.value("src1", "state_label"),
    }),
  );
  const frozen = samples.at(-1)?.progress ?? -1;
  expect(frozen).toBeGreaterThan(0.2);
  expect(frozen).toBeLessThan(0.45);
  expect(samples.every((s) => s.progress === frozen && s.state === "down_planned")).toBe(true);
  rig.engine.runtime.setMemberValue("src1", "run_command", true);
  const length = num(rig.value("src1", "cycle_length_s"));
  expect(length).toBeGreaterThanOrEqual(100);
  let finished = 0;
  rig.runTo(400, 1, () => {
    const actual = num(rig.value("src1", "actual_cycle_time"));
    if (actual > 0 && finished === 0) finished = actual;
  });
  // the cycle ran 30 s longer for the stop: actual = length + the 30 s it was paused
  expect(finished).toBeGreaterThan(length + 29);
  expect(finished).toBeLessThan(length + 32);
});

test("progress climbs through the cycle from 0 and the output waiting for room reads 1", () => {
  const rig = flowRig([
    flow([
      source({ cycle_cv: 0, cycle_s: 50, emit: 1 }),
      {
        id: "sink",
        mode: "batch",
        stations: ["sink1"],
        from: ["src"],
        buffer: { capacity: 1 },
        cycle_s: 1000,
        take: 1,
        emit: 1,
        unit: "rack",
      },
    ]),
  ]);
  const seen: number[] = [];
  rig.runTo(500, 1, () => seen.push(num(rig.value("src1", "cycle_progress"))));
  expect(seen[9]).toBeCloseTo(10 / 50, 6);
  expect(seen[24]).toBeCloseTo(25 / 50, 6);
  expect(seen.slice(0, 49).every((p, i, a) => i === 0 || p >= (a[i - 1] ?? 0))).toBe(true);
  expect(seen.at(-1)).toBeLessThanOrEqual(1);
  expect(Math.max(...seen)).toBe(1);
});

test("a rate station publishes the share of its current input unit cut, wrapping once per unit", () => {
  const rig = flowRig([
    flow([
      source({ cycle_cv: 0, cycle_s: 10, emit: 3 }),
      {
        id: "cut",
        mode: "rate",
        stations: ["cut1"],
        from: ["src"],
        buffer: { capacity: 10 },
        rate_per_min: 60,
        take: 1,
        emit: 120,
        unit: "patch",
      },
    ]),
  ]);
  const seen: number[] = [];
  let length = 0;
  rig.runTo(10 + 3 * 120 + 5, 1, () => {
    if (rig.value("cut1", "state_label") === "running") {
      seen.push(num(rig.value("cut1", "cycle_progress")));
      length = num(rig.value("cut1", "cycle_length_s"));
    }
  });
  expect(length).toBeCloseTo(120, 6);
  expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...seen)).toBeLessThan(1);
  const wraps = seen.filter((p, i) => i > 0 && p < (seen[i - 1] ?? 0)).length;
  expect(wraps).toBe(3);
  expect(seen[60]).toBeGreaterThan(0.45);
  expect(seen[60]).toBeLessThan(0.55);
});

test("a hold room publishes no cycle members", () => {
  const rig = flowRig([
    flow([
      source({ cycle_cv: 0, emit: 1 }),
      {
        id: "cure",
        mode: "hold",
        stations: ["room"],
        from: ["src"],
        buffer: { capacity: 4 },
        dwell_s: 500,
        capacity: 4,
        unit: "rack",
      },
    ]),
  ]);
  rig.runTo(10, 1);
  expect(rig.value("room", "cycle_progress")).toBeUndefined();
  expect(rig.value("room", "lots_held")).toBeDefined();
});

test("a batch station publishes the input units of its cycle: a full pack, then the lot's short last pack", () => {
  const rig = flowRig([
    flow([
      source({ cycle_cv: 0, cycle_s: 10, emit: 25 }),
      {
        id: "pack",
        mode: "batch",
        stations: ["pack1"],
        from: ["src"],
        buffer: { capacity: 100 },
        cycle_s: 20,
        take: 12,
        emit: 1,
        unit: "carton",
      },
    ]),
  ]);
  const seen: number[] = [];
  rig.runTo(10 + 3 * 20 + 5, 1, () => {
    if (rig.value("pack1", "state_label") === "running")
      seen.push(num(rig.value("pack1", "cycle_input_units")));
  });
  expect([...new Set(seen)]).toEqual([12, 1]);
  expect(seen.filter((n) => n === 1).length).toBeGreaterThan(10);
});

const packStages = (lotSize: number) => [
  source({ cycle_cv: 0, cycle_s: 10, emit: lotSize, unit: "pouch" }),
  {
    id: "pack",
    mode: "batch",
    stations: ["pack1"],
    from: ["src"],
    buffer: { capacity: 200 },
    cycle_s: 2,
    take: 12,
    emit: 1,
    unit: "carton",
  },
  {
    id: "case",
    mode: "batch",
    stations: ["case1"],
    from: ["pack"],
    buffer: { capacity: 100 },
    cycle_s: 5,
    take: 10,
    emit: 1,
    unit: "case",
  },
];

function casesOf(lotSize: number, seconds: number) {
  const rig = flowRig([flow(packStages(lotSize))]);
  const cycles: { lot: string; units: number; gap: number }[] = [];
  rig.runTo(seconds, 1, () => {
    const units = num(rig.value("case1", "cycle_input_units"));
    const gap = num(rig.value("case1", "cycle_input_gap"));
    const lot = String(rig.value("case1", "lot_id"));
    const last = cycles.at(-1);
    if (units > 0 && (!last || last.lot !== lot || last.units !== units || last.gap !== gap))
      cycles.push({ lot, units, gap });
  });
  return { rig, cycles };
}

test("a lot's short last carton is carried to the case that takes it, and only to that case", () => {
  const { rig, cycles } = casesOf(30, 400);
  // 30 pouches: cartons of 12, 12 and 6; one case takes all three, the short one among them
  const lots = new Map(cycles.map((c) => [c.lot, c]));
  expect(lots.size).toBeGreaterThanOrEqual(2);
  for (const c of lots.values()) {
    expect(c.units).toBe(3);
    expect(c.gap).toBeCloseTo(0.5, 9);
  }
  expect(num(rig.value("pack1", "short_cycles"))).toBeGreaterThanOrEqual(2);
});

test("full cartons carry no gap, and a lot of exactly ten cartons still carries its short carton in its full case", () => {
  const full = casesOf(120, 400);
  expect(full.cycles.length).toBeGreaterThan(0);
  expect(full.cycles.every((c) => c.units === 10 && c.gap === 0)).toBe(true);
  expect(num(full.rig.value("pack1", "short_cycles"))).toBe(0);
  // 114 pouches: nine cartons of 12 and one of 6 = ten cartons, one full case with a short carton
  const nested = casesOf(114, 400);
  const first = nested.cycles[0];
  expect(first?.units).toBe(10);
  expect(first?.gap).toBeCloseTo(0.5, 9);
  expect(num(nested.rig.value("pack1", "short_cycles"))).toBeGreaterThanOrEqual(2);
  expect(num(nested.rig.value("case1", "short_cycles"))).toBe(0);
});

test("each short cycle counts once at completion: two lots in a row add two", () => {
  const rig = flowRig([flow(packStages(30))]);
  let seen = 0;
  rig.runTo(60, 1, () => {
    seen = Math.max(seen, num(rig.value("pack1", "short_cycles")));
  });
  // lots take 10 s to make and cartoning keeps pace: by 60 s about five lots, one short carton each
  expect(seen).toBeGreaterThanOrEqual(4);
  expect(seen).toBeLessThanOrEqual(6);
});

test("a source batch is never short and its output carries no gap", () => {
  const rig = flowRig([flow(packStages(30))]);
  let gap = 0;
  rig.runTo(100, 1, () => {
    gap = Math.max(gap, num(rig.value("pack1", "cycle_input_gap")));
  });
  expect(num(rig.value("src1", "short_cycles"))).toBe(0);
  expect(gap).toBe(0);
  expect(num(rig.value("pack1", "short_cycles"))).toBeGreaterThanOrEqual(5);
});

test("a short carton's gap goes to the one consumer that takes it, whichever route it follows", () => {
  const rig = flowRig([
    flow([
      ...packStages(30).slice(0, 2),
      ...["a", "b"].map((id) => ({
        id: `case-${id}`,
        mode: "batch",
        stations: [`case-${id}`],
        from: ["pack"],
        buffer: { capacity: 100 },
        cycle_s: 5,
        cycle_cv: 0,
        take: 1,
        emit: 1,
        unit: "case",
      })),
    ]),
  ]);
  const gaps = new Map<string, number>();
  rig.runTo(40, 1, () => {
    for (const id of ["case-a", "case-b"])
      if (rig.value(id, "lot_id") === "AL-000001")
        gaps.set(id, Math.max(gaps.get(id) ?? 0, num(rig.value(id, "cycle_input_gap"))));
  });
  expect([...gaps.keys()].sort()).toEqual(["case-a", "case-b"]);
  expect([...gaps.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(0.5, 9);
});
