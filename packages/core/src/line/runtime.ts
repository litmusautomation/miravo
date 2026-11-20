import type { MemberChanged, MiravoTemplate, SeededRNG } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { AssetNode } from "../asset-graph.ts";
import type { SchedulerRuntime } from "../scheduler-helpers.ts";
import { writeMemberValue } from "../scheduler-helpers.ts";
import { calendarAt, type Shifts } from "./calendar.ts";
import { PRODUCTION_MEMBERS, STATES, type StationState } from "./members.ts";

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

export function resolveState(input: {
  readonly scheduled: boolean;
  readonly planned: string;
  readonly fault: string;
  readonly blocked: boolean;
  readonly starved: boolean;
}): { state: StationState; reason: string } {
  if (!input.scheduled) return { state: "off_shift", reason: "off_shift" };
  if (input.planned) return { state: "down_planned", reason: input.planned };
  if (input.fault) return { state: "down_unplanned", reason: input.fault };
  if (input.blocked) return { state: "blocked", reason: "blocked" };
  if (input.starved) return { state: "starved", reason: "starved" };
  return { state: "running", reason: "" };
}

/** Serial, event-driven material runtime; all mutable line state commits after resolution. */
export class LineRuntime {
  readonly #lines: Line[] = [];
  readonly #pendingInitial = new Map<string, MemberChanged[]>();
  readonly #cycleRngs = new Map<string, SeededRNG>();
  constructor(private readonly runtime: SchedulerRuntime) {}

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
    return this.#lines.flatMap((l) => l.stations.map((s) => s.config.asset));
  }
  isStation(id: string): boolean {
    return this.stationIds().includes(id);
  }
  stationLine(id: string): string | undefined {
    return this.#lines.find((l) => l.stations.some((s) => s.config.asset === id))?.name;
  }
  reset(clear = false): void {
    this.#pendingInitial.clear();
    this.#cycleRngs.clear();
    if (clear) {
      this.#lines.length = 0;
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
    this.step(0, 0, []);
  }
  remove(id: string): void {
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
    const model = this.runtime.getModel(node.assetType);
    let derate = 1;
    let scrap =
      config.scrap_rate +
      (model?.lifecycle?.stages.find((s) => s.name === node.lifecycleStage)?.scrap_rate_add ?? 0);
    let stop = "";
    for (const fault of model?.faults ?? []) {
      if (!node.activeFaults.has(fault.name)) continue;
      const effect = fault.production_effect;
      if (effect === "stop") stop ||= fault.name;
      else if (effect && "derate" in effect) derate *= effect.derate;
      else if (effect && "scrap" in effect) scrap += effect.scrap;
    }
    return { cycle: config.ideal_cycle_s / derate, scrap: Math.min(1, Math.max(0, scrap)), stop };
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
              if (rule.resets) this.runtime.resetMembers(node.id, rule.resets);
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
    const values = new Map<string, number | string | boolean>([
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
    const command = node.memberDefs.get("run_command");
    if (
      command?.dataType === "Boolean" &&
      (command.access === "readwrite" || command.access === "write")
    )
      values.set("run_command", s.state === "running");
    const hasProcessHistory = node.previousProcessValues.size > 0;
    for (const [name, value] of values) {
      writeMemberValue(node, name, value, time, "good", delta);
      node.previousMembers.set(name, value);
      if (hasProcessHistory) node.previousProcessValues.set(name, value);
    }
  }
}
