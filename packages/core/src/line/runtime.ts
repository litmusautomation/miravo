import type {
  MemberChanged,
  MemberDefinition,
  MemberScalar,
  MiravoTemplate,
  SeededRNG,
} from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { AssetNode } from "../asset-graph.ts";
import type { EventBus } from "../event-bus.ts";
import type { SchedulerRuntime } from "../scheduler-helpers.ts";
import { calendarAt, type Shifts } from "./calendar.ts";
import { productionEffects } from "./effects.ts";
import {
  PRODUCTION_MEMBERS,
  plantMemberNames,
  STATES,
  type StationState,
  stationMemberDefs,
} from "./members.ts";
import { holdRuns } from "./plant-flow-hold.ts";
import { type LotReport, PlantFlowRuntime } from "./plant-flow-runtime.ts";
import { publishMembers } from "./publish.ts";
import { resolveState } from "./resolve-state.ts";

export { resolveState };

type StationConfig = NonNullable<
  MiravoTemplate["areas"][number]["lines"][number]["flow"]
>["stations"][number];
interface Station {
  readonly config: StationConfig;
  progress: number;
  started: number;
  factor: number;
  inProcess: boolean;
  good: number;
  scrap: number;
  actual: number;
  changeoverUntil: number;
  minorStopIn: number | undefined;
  minorStopUntil: number;
  state: StationState;
  reason: string;
  readonly times: Map<StationState, number>;
  scheduled: number;
}
interface Line {
  readonly name: string;
  runId: string;
  readonly stations: Station[];
  readonly levels: number[];
  readonly shifts: Shifts;
  sourceOut: number;
  sinkIn: number;
}
export interface LineSummary {
  readonly line: string;
  readonly stations: readonly {
    readonly id: string;
    readonly state: string;
    readonly good: number;
    readonly scrap: number;
  }[];
  readonly buffers: readonly {
    readonly after: string;
    readonly level: number;
    readonly capacity: number;
  }[];
}

const PACING_LEVEL_SHARE = 0.5;
/** E|N(0, 1)| = √(2/π): a station's mean cycle is nominal × (1 + cycle_cv × this). */
const MEAN_ABS_NORMAL = Math.sqrt(2 / Math.PI);

/** Serial, event-driven material runtime; all mutable line state commits after resolution. */
export class LineRuntime {
  readonly #lines: Line[] = [];
  readonly #pendingInitial = new Map<string, MemberChanged[]>();
  readonly #cycleRngs = new Map<string, SeededRNG>();
  readonly #plants: PlantFlowRuntime;
  constructor(
    private readonly runtime: SchedulerRuntime,
    bus: EventBus,
  ) {
    this.#plants = new PlantFlowRuntime(runtime, bus);
  }

  validate(template: MiravoTemplate): void {
    const known = new Set(this.stationIds());
    for (const area of template.areas)
      for (const line of area.lines) {
        if (!line.flow) continue;
        for (const config of line.flow.stations) {
          if (known.has(config.asset))
            throw new MiravoError(
              `Station '${config.asset}' already belongs to a line.`,
              "Unload the old template or choose unique explicit station ids.",
            );
          known.add(config.asset);
        }
      }
    this.#plants.validate(template, known);
  }
  configure(template: MiravoTemplate): void {
    this.validate(template);
    for (const area of template.areas)
      for (const line of area.lines) {
        if (!line.flow) continue;
        const levels = line.flow.stations.slice(0, -1).map((s) => s.buffer_after?.initial ?? 0);
        this.#lines.push({
          name: `${area.name}/${line.name}`,
          runId: crypto.randomUUID(),
          shifts: template.shifts,
          levels,
          sourceOut: levels.reduce((a, b) => a + b, 0),
          sinkIn: 0,
          stations: line.flow.stations.map((config) => this.#newStation(config)),
        });
      }
    this.#plants.configure(template);
  }
  #newStation(config: StationConfig): Station {
    return {
      config,
      progress: 0,
      started: 0,
      factor: 1,
      inProcess: false,
      good: 0,
      scrap: 0,
      actual: 0,
      changeoverUntil: 0,
      minorStopIn: undefined,
      minorStopUntil: 0,
      state: "idle",
      reason: "",
      times: new Map(STATES.map((s) => [s, 0])),
      scheduled: 0,
    };
  }
  initializeStation(id: string): void {
    this.#plants.initializeStation(id);
    for (const line of this.#lines) {
      const station = line.stations.find((s) => s.config.asset === id);
      if (station) {
        this.#publish(station, line.runId, 0, []);
        const node = this.runtime.getAssets().get(id);
        if (!node) continue;
        const initial: MemberChanged[] = [];
        for (const name of [...PRODUCTION_MEMBERS.keys(), "run_command"]) {
          const member = node.members.get(name);
          if (member) initial.push({ assetId: id, memberName: name, ...member });
        }
        this.#pendingInitial.set(id, initial);
      }
    }
  }
  stationIds(): readonly string[] {
    return [
      ...this.#lines.flatMap((l) => l.stations.map((s) => s.config.asset)),
      ...this.#plants.stationIds(),
    ];
  }
  isStation(id: string): boolean {
    return (
      this.#lines.some((l) => l.stations.some((s) => s.config.asset === id)) ||
      this.#plants.isStation(id)
    );
  }
  /**
   * Whether the station's machine runs now. A line station runs while its state is `running`; a
   * hold room (curing room) also runs while blocked or empty, and stops only for a fault or a stop.
   */
  stationRuns(id: string, state: unknown): boolean {
    return this.#plants.stageOf(id)?.config.mode === "hold" ? holdRuns(state) : state === "running";
  }
  get now(): number {
    return this.#plants.now;
  }
  poweredFlow(id: string): string | undefined {
    return this.#plants.poweredFlow(id);
  }
  stationLine(id: string): string | undefined {
    return (
      this.#lines.find((l) => l.stations.some((s) => s.config.asset === id))?.name ??
      this.#plants.stationFlow(id)
    );
  }
  /** Model members of a station: production members for line stations, plus lot members in flows. */
  memberDefsFor(
    id: string,
    defs: ReadonlyMap<string, MemberDefinition>,
  ): ReadonlyMap<string, MemberDefinition> {
    const plant = this.#plants.memberDefsFor(id, defs);
    if (plant) return plant;
    return this.#lines.some((l) => l.stations.some((s) => s.config.asset === id))
      ? stationMemberDefs(defs)
      : defs;
  }
  /** Names of the members the line layer publishes for a station. */
  stationMemberNames(id: string): ReadonlySet<string> {
    const stage = this.#plants.stageOf(id);
    return stage
      ? plantMemberNames(stage.config, stage.tracked)
      : new Set(PRODUCTION_MEMBERS.keys());
  }
  flowLots(name: string): readonly LotReport[] {
    return this.#plants.lots(name);
  }
  reset(clear = false): void {
    this.#pendingInitial.clear();
    this.#cycleRngs.clear();
    if (clear) {
      this.#lines.length = 0;
      this.#plants.reset(true);
      return;
    }
    for (const line of this.#lines) {
      line.runId = crypto.randomUUID();
      line.stations.splice(
        0,
        line.stations.length,
        ...line.stations.map((s) => this.#newStation(s.config)),
      );
      line.levels.splice(
        0,
        line.levels.length,
        ...line.stations.slice(0, -1).map((s) => s.config.buffer_after?.initial ?? 0),
      );
      line.sourceOut = line.levels.reduce((a, b) => a + b, 0);
      line.sinkIn = 0;
    }
    this.#stepLines(0, 0, []);
    this.#plants.reset(false);
  }
  remove(id: string): void {
    this.#plants.remove(id);
    for (let i = this.#lines.length - 1; i >= 0; i--)
      if (this.#lines[i]?.stations.some((s) => s.config.asset === id)) {
        for (const s of this.#lines[i]?.stations ?? []) {
          this.#pendingInitial.delete(s.config.asset);
          this.#cycleRngs.delete(s.config.asset);
        }
        this.#lines.splice(i, 1);
      }
  }
  summary(): readonly LineSummary[] {
    return [...this.#lineSummary(), ...this.#plants.summary()];
  }
  #lineSummary(): readonly LineSummary[] {
    return this.#lines.map((l) => ({
      line: l.name,
      stations: l.stations.map((s) => ({
        id: s.config.asset,
        state: s.state,
        good: s.good >>> 0,
        scrap: s.scrap >>> 0,
      })),
      buffers: l.levels.map((level, i) => ({
        after: l.stations[i]?.config.asset ?? "",
        level,
        capacity: l.stations[i]?.config.buffer_after?.capacity ?? 0,
      })),
    }));
  }
  /** Diagnostic inventory, including initial WIP in sourceOut. */
  inventory(): readonly {
    sourceOut: number;
    scrap: number;
    sinkIn: number;
    buffers: number;
    inProcess: number;
  }[] {
    return this.#lines.map((l) => ({
      sourceOut: l.sourceOut,
      scrap: l.stations.reduce((n, s) => n + s.scrap, 0),
      sinkIn: l.sinkIn,
      buffers: l.levels.reduce((a, b) => a + b, 0),
      inProcess: l.stations.filter((s) => s.inProcess).length,
    }));
  }
  #effects(node: AssetNode, config: StationConfig): { cycle: number; scrap: number; stop: string } {
    const { derate, scrap, stop } = productionEffects(
      this.runtime.getModel(node.assetType),
      node,
      config.scrap_rate,
    );
    return { cycle: config.ideal_cycle_s / derate, scrap, stop };
  }
  #cycleOf(line: Line, i: number, part = true): number {
    const s = line.stations[i];
    if (!s) return 0;
    const node = this.runtime.getAssets().get(s.config.asset);
    const nominal = node ? this.#effects(node, s.config).cycle : s.config.ideal_cycle_s;
    const own = nominal * (part ? s.factor : 1 + s.config.cycle_cv * MEAN_ABS_NORMAL);
    const feed = line.stations[i - 1];
    if (!feed || feed.state !== "running") return own;
    const half = Math.floor((feed.config.buffer_after?.capacity ?? 0) * PACING_LEVEL_SHARE);
    return (line.levels[i - 1] ?? 0) <= half
      ? Math.max(own, this.#cycleOf(line, i - 1, false))
      : own;
  }
  #cycleRng(id: string): SeededRNG | undefined {
    let rng = this.#cycleRngs.get(id);
    if (!rng) {
      rng = this.runtime.getAssetRng(id)?.forkStable?.("line-cycle");
      if (rng) this.#cycleRngs.set(id, rng);
    }
    return rng;
  }
  #minorStopDraw(id: string, mean: number): number {
    return -Math.log(1 - (this.#cycleRng(id)?.next() ?? 0.5)) * mean;
  }
  #settle(line: Line, time: number): void {
    const calendar = calendarAt(line.shifts, time);
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < line.stations.length; i++) {
        const s = line.stations[i];
        if (!s) continue;
        const node = this.runtime.getAssets().get(s.config.asset);
        if (!node) continue;
        const manual = this.runtime.getMemberOverride(node.id, "run_command") === false;
        const planned = calendar.onBreak
          ? "break"
          : manual
            ? "manual_stop"
            : time < s.changeoverUntil
              ? "changeover"
              : "";
        const result = resolveState({
          scheduled: calendar.scheduled,
          planned,
          fault:
            this.#effects(node, s.config).stop || (time < s.minorStopUntil ? "minor_stop" : ""),
          blocked:
            i < line.levels.length &&
            (line.levels[i] ?? 0) >= (s.config.buffer_after?.capacity ?? 1),
          starved:
            !s.inProcess &&
            i > 0 &&
            (line.levels[i - 1] ?? 0) === 0 &&
            line.stations[i - 1]?.state !== "running",
        });
        s.state = result.state;
        s.reason = result.reason;
        if (s.state === "running" && !s.inProcess && (i === 0 || (line.levels[i - 1] ?? 0) > 0)) {
          if (i === 0) line.sourceOut++;
          else line.levels[i - 1] = (line.levels[i - 1] ?? 0) - 1;
          s.inProcess = true;
          s.started = time;
          const cv = s.config.cycle_cv;
          s.factor = cv > 0 ? 1 + Math.abs(this.#cycleRng(node.id)?.nextGaussian(0, cv) ?? 0) : 1;
          changed = true;
        }
      }
    }
  }
  step(dt: number, end: number, delta: MemberChanged[]): void {
    this.#stepLines(dt, end, delta);
    this.#plants.step(dt, end, delta);
  }
  #stepLines(dt: number, end: number, delta: MemberChanged[]): void {
    for (const initial of this.#pendingInitial.values()) delta.push(...initial);
    this.#pendingInitial.clear();
    for (const committed of this.#lines) {
      if (committed.stations.some((s) => !this.runtime.hasAsset(s.config.asset))) continue;
      const line: Line = {
        ...committed,
        levels: [...committed.levels],
        stations: committed.stations.map((s) => ({ ...s, times: new Map(s.times) })),
      };
      let time = end - dt;
      this.#settle(line, time);
      while (time < end - 1e-9) {
        let next = Math.min(end, calendarAt(line.shifts, time).next);
        for (const [i, s] of line.stations.entries()) {
          if (s.changeoverUntil > time) next = Math.min(next, s.changeoverUntil);
          if (s.minorStopUntil > time) next = Math.min(next, s.minorStopUntil);
          if (s.config.minor_stops && s.minorStopIn === undefined)
            s.minorStopIn = this.#minorStopDraw(
              s.config.asset,
              3600 / s.config.minor_stops.rate_per_hour,
            );
          if (s.state === "running" && s.inProcess && s.minorStopIn !== undefined)
            next = Math.min(next, time + Math.max(0, s.minorStopIn));
          if (s.state === "running" && s.inProcess)
            next = Math.min(next, time + Math.max(0, 1 - s.progress) * this.#cycleOf(line, i));
        }
        const span = next - time;
        for (const [i, s] of line.stations.entries()) {
          s.times.set(s.state, (s.times.get(s.state) ?? 0) + span);
          if (s.state !== "off_shift" && s.reason !== "break") s.scheduled += span;
          if (s.state === "running" && s.inProcess) {
            s.progress += span / this.#cycleOf(line, i);
            if (s.minorStopIn !== undefined) s.minorStopIn -= span;
          }
        }
        time = next;
        for (let i = 0; i < line.stations.length; i++) {
          const s = line.stations[i];
          if (!s || s.progress < 1 - 1e-9 || s.state !== "running" || !s.inProcess) continue;
          const node = this.runtime.getAssets().get(s.config.asset);
          if (!node) continue;
          const rate = this.#effects(node, s.config).scrap;
          const scrapped = rate > 0 && (this.runtime.getAssetRng(node.id)?.next() ?? 1) < rate;
          if (scrapped) s.scrap++;
          else {
            s.good++;
            if (i === line.stations.length - 1) line.sinkIn++;
            else line.levels[i] = (line.levels[i] ?? 0) + 1;
          }
          s.actual = time - s.started;
          s.progress = 0;
          s.inProcess = false;
          for (const rule of line.shifts?.changeovers ?? [])
            if (rule.station === node.id && (s.good + s.scrap) % rule.every_parts === 0) {
              s.changeoverUntil = Math.max(s.changeoverUntil, time + rule.minutes * 60);
              if (rule.resets) this.runtime.resetMembers(node.id, rule.resets, time);
            }
        }
        for (const s of line.stations) {
          const stops = s.config.minor_stops;
          if (!stops || !s.inProcess || s.minorStopIn === undefined || s.minorStopIn > 1e-9)
            continue;
          s.minorStopUntil = time + this.#minorStopDraw(s.config.asset, stops.mean_s);
          s.minorStopIn = this.#minorStopDraw(s.config.asset, 3600 / stops.rate_per_hour);
        }
        this.#settle(line, time);
      }
      Object.assign(committed, line);
      for (const s of line.stations) this.#publish(s, line.runId, end, delta);
    }
  }
  #publish(s: Station, runId: string, time: number, delta: MemberChanged[]): void {
    const node = this.runtime.getAssets().get(s.config.asset);
    if (!node) return;
    const values = new Map<string, MemberScalar>([
      ["state", STATES.indexOf(s.state)],
      ["state_label", s.state],
      ["stop_reason", s.reason],
      ["good_count", s.good >>> 0],
      ["scrap_count", s.scrap >>> 0],
      ["ideal_cycle_time", s.config.ideal_cycle_s],
      ["actual_cycle_time", s.actual],
      ["scheduled_time_s", s.scheduled],
      ["run_id", runId],
      ...STATES.map((state) => [`time_${state}_s`, s.times.get(state) ?? 0] as const),
    ]);
    publishMembers(node, values, s.state === "running", time, delta);
  }
}
