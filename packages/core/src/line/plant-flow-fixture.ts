import { AssetModelSchema, type MiravoTemplate, MiravoTemplateSchema } from "@miravo/shared";
import { createEngine } from "../engine.ts";

type Shifts = MiravoTemplate["shifts"];

export interface FlowRig {
  readonly engine: ReturnType<typeof createEngine>;
  now(): number;
  /** Run the real scheduler for `count` ticks. */
  ticks(count: number): void;
  simTime(): number;
  /** Step the line layer to `seconds` of simulated time in steps of at most `dt`. */
  runTo(seconds: number, dt?: number, each?: () => void): void;
  value(id: string, member: string): number | string | boolean | undefined;
}

const PRODUCTS = [
  { code: "A", id: 1, name: "Alpha", lot_prefix: "AL" },
  { code: "B", id: 2, name: "Beta", lot_prefix: "BE" },
];

interface FlowSpec {
  readonly stages: readonly Record<string, unknown>[];
  readonly [key: string]: unknown;
}

/** A flow of the given stages; each stage lists its stations, and every station is a `machine`. */
export function flow(
  stages: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
): FlowSpec {
  return {
    name: "plant",
    products: PRODUCTS,
    schedule: [{ product: "A", lots: 1 }],
    ...extra,
    stages,
  };
}

/** An engine with one template holding `flows` over `machine` assets; no scheduler timer runs. */
export function flowRig(
  flows: FlowSpec[],
  options: { shifts?: Shifts; multiplier?: number; startAt?: number } = {},
): FlowRig {
  const engine = createEngine({
    factoryName: "flow-test",
    seed: 23,
    timeMultiplier: options.multiplier ?? 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel(
    AssetModelSchema.parse({
      schema_version: "2",
      model: { name: "machine" },
      members: {
        run_command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
        alarm: { kind: "variable", data_type: "Boolean", access: "readwrite", default: false },
        label: { kind: "variable", data_type: "String", access: "readwrite", default: "ok" },
        wear: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
      },
      faults: [
        { name: "stop", trigger: { rate_per_hour: 0 }, effects: {}, production_effect: "stop" },
        {
          name: "slow",
          trigger: { rate_per_hour: 0 },
          effects: {},
          production_effect: { derate: 0.5 },
        },
      ],
    }),
  );
  const ids = [
    ...new Set(
      flows.flatMap((f) =>
        (f.stages as { stations: string[] }[]).flatMap((stage) => stage.stations),
      ),
    ),
  ];
  const template = MiravoTemplateSchema.parse({
    kind: "MiravoTemplate",
    version: "1",
    name: "flow-test",
    ...(options.shifts ? { shifts: options.shifts } : {}),
    areas: [
      {
        name: "area",
        lines: [{ name: "line", assets: ids.map((id) => ({ model: "machine", id })) }],
      },
    ],
    flows,
  });
  const startAt = options.startAt ?? 0;
  if (startAt > 0) engine.runtime.lines.step(startAt, startAt, []);
  engine.runtime.lines.configure(template);
  for (const id of ids) engine.runtime.spawn("machine", 1, { assetName: id });
  engine.runtime.lines.step(0, startAt, []);
  let clock = startAt;
  const rig: FlowRig = {
    engine,
    now: () => clock,
    ticks(count) {
      for (let i = 0; i < count; i++) engine.scheduler.tick();
    },
    simTime: () => engine.scheduler.getSimulationTime(),
    runTo(seconds, dt = 60, each) {
      while (clock < seconds - 1e-9) {
        const step = Math.min(dt, seconds - clock);
        clock += step;
        engine.runtime.lines.step(step, clock, []);
        each?.();
      }
    },
    value: (id, member) => engine.runtime.getAssets().get(id)?.members.get(member)?.value,
  };
  return rig;
}

/** A batch source: each cycle emits `emit` units of a new lot. */
export function sourceStage(cycle = 10, emit = 10, extra: Record<string, unknown> = {}) {
  return {
    id: "src",
    mode: "batch",
    stations: ["src1"],
    cycle_s: cycle,
    cycle_cv: 0,
    emit,
    unit: "kg",
    ...extra,
  };
}

/** A batch stage taking 10 and emitting 10 units in `cycle_s` 100 unless `extra` says otherwise. */
export function batchStage(
  id: string,
  stations: string[],
  from: string[],
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    mode: "batch",
    stations,
    from,
    buffer: { capacity: 100 },
    cycle_s: 100,
    cycle_cv: 0,
    take: 10,
    emit: 10,
    unit: "kg",
    ...extra,
  };
}

/** Run to `until` in steps of `dt` and read `read()` after each step. */
export function record<T>(
  rig: FlowRig,
  until: number,
  dt: number,
  read: () => T,
): { t: number; v: T }[] {
  const rows: { t: number; v: T }[] = [];
  rig.runTo(until, dt, () => rows.push({ t: rig.now(), v: read() }));
  return rows;
}
