import type { MemberChanged, MemberDefinition, MiravoTemplate, PlantStage } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { EventBus } from "../event-bus.ts";
import type { SchedulerRuntime } from "../scheduler-helpers.ts";
import { productionEffects } from "./effects.ts";
import { plantStationMemberDefs } from "./members.ts";
import { buildFlow, validateFlow } from "./plant-flow-build.ts";
import { roomRuns } from "./plant-flow-hold.ts";
import { emptyLedger } from "./plant-flow-material.ts";
import { stationValues } from "./plant-flow-publish.ts";
import { advance, nextEvent, settle } from "./plant-flow-sim.ts";
import {
  EPS,
  type Flow,
  type FlowEnv,
  type FlowStation,
  type StageLedger,
  stationsOf,
  unitsOf,
} from "./plant-flow-types.ts";
import { checkStageInputs } from "./plant-flow-validate.ts";
import { publishMembers } from "./publish.ts";
import type { LineSummary } from "./runtime.ts";

/** Buffer levels and capacities publish as integers the state schema accepts, which stops at 2^53 - 1. */
const wholeUnits = (units: number): number => Math.min(Math.round(units), Number.MAX_SAFE_INTEGER);

/** One lot's ledger per stage, with the units it still has in buffers and rooms. */
export interface LotReport {
  readonly lot: string;
  readonly seq: number;
  readonly product: string;
  readonly created: number;
  readonly busy: boolean;
  /** A hold room lost cure control for longer than its limit while the lot was inside. */
  readonly flagged: boolean;
  readonly qa: ReadonlyMap<string, string>;
  readonly stages: ReadonlyMap<string, StageLedger & { buffered: number; held: number }>;
}

/** Plant flows: stages joined by `from`, lots moving FIFO through buffers, pools and holds. */
export class PlantFlowRuntime {
  readonly #flows: Flow[] = [];
  readonly #pendingInitial = new Map<string, MemberChanged[]>();
  #now = 0;
  constructor(
    private readonly runtime: SchedulerRuntime,
    private readonly bus: EventBus,
  ) {}

  get now(): number {
    return this.#now;
  }
  stationIds(): readonly string[] {
    return this.#flows.flatMap((f) => stationsOf(f).map((s) => s.id));
  }
  #stationOf(id: string): FlowStation | undefined {
    for (const flow of this.#flows)
      for (const stage of flow.stages) for (const s of stage.stations) if (s.id === id) return s;
    return undefined;
  }
  isStation(id: string): boolean {
    return this.#stationOf(id) !== undefined;
  }
  stationFlow(id: string): string | undefined {
    return this.#flows.find((f) => stationsOf(f).some((s) => s.id === id))?.name;
  }
  stageOf(id: string) {
    return this.#stationOf(id)?.stage;
  }
  memberDefsFor(id: string, defs: ReadonlyMap<string, MemberDefinition>) {
    const stage = this.stageOf(id);
    return stage ? plantStationMemberDefs(defs, stage.config, stage.tracked) : undefined;
  }

  #validateControl(template: MiravoTemplate, stage: PlantStage): void {
    const id = stage.stations[0];
    const bound = template.areas
      .flatMap((area) => area.lines.flatMap((line) => line.assets))
      .find((a) => a.id === id);
    const model = bound && this.runtime.getModel(bound.model);
    if (!bound || !model) return;
    checkStageInputs(stage, {
      name: bound.model,
      faults: new Set((model.faults ?? []).map((f) => f.name)),
      defs: model.memberDefs,
    });
  }

  validate(template: MiravoTemplate, known: Set<string>): void {
    for (const flow of template.flows ?? []) {
      validateFlow(flow);
      const feeder = flow.power_available;
      if (feeder) {
        const source = template.areas
          .flatMap((area) => area.lines.flatMap((line) => line.assets))
          .find((asset) => asset.id === feeder.asset);
        const signal = source && this.runtime.getModel(source.model)?.memberDefs.get(feeder.member);
        if (!signal || signal.dataType === "String")
          throw new MiravoError(
            `Invalid feeder '${feeder.asset}.${feeder.member}'.`,
            "Bind power_available to a Boolean or numeric member.",
          );
      }
      for (const stage of flow.stages) this.#validateControl(template, stage);
      for (const stage of flow.stages)
        for (const id of stage.stations) {
          if (known.has(id))
            throw new MiravoError(
              `Station '${id}' already belongs to a line or flow.`,
              "Unload the old template or choose unique explicit station ids.",
            );
          known.add(id);
        }
    }
  }
  configure(template: MiravoTemplate): void {
    for (const config of template.flows ?? [])
      this.#flows.push(buildFlow(config, template.shifts, this.#env(), this.#now));
  }
  #env(): FlowEnv {
    const runtime = this.runtime;
    return {
      completed: (event) => this.bus.emit("flow:serial", event),
      readNumber(id, member) {
        const value = runtime.getAssets().get(id)?.members.get(member)?.value;
        if (typeof value !== "number" || !Number.isFinite(value))
          throw new MiravoError(
            `Unreadable ${id}.${member}.`,
            "Provide a finite numeric tool wear percentage.",
          );
        return value;
      },
      resetMembers: (id, names) => runtime.resetMembers(id, names),
      effectsOf(id, baseScrap) {
        const node = runtime.getAssets().get(id);
        return node
          ? productionEffects(runtime.getModel(node.assetType), node, baseScrap)
          : { derate: 1, scrap: baseScrap, stop: "" };
      },
      manualStop: (id) => runtime.getMemberOverride(id, "run_command") === false,
      hasAsset: (id) => runtime.hasAsset(id),
      rng: (id) => runtime.getAssetRng(id),
      fork: (id, label) => runtime.getAssetRng(id)?.forkStable?.(label),
      hasFault(id, names) {
        const active = runtime.getAssets().get(id)?.activeFaults;
        return !!active && names.some((name) => active.has(name));
      },
      isOn(id, member) {
        const value = runtime.getAssets().get(id)?.members.get(member)?.value;
        if (typeof value === "boolean") return value;
        return typeof value !== "number" || Number.isNaN(value) || value > 0.5;
      },
    };
  }

  initializeStation(id: string): void {
    for (const flow of this.#flows) {
      const station = stationsOf(flow).find((s) => s.id === id);
      if (!station) continue;
      this.#publish(flow, station, this.#now, []);
      const node = this.runtime.getAssets().get(id);
      if (!node) continue;
      const initial: MemberChanged[] = [];
      for (const name of [...stationValues(flow, station, this.#now).keys(), "run_command"]) {
        const member = node.members.get(name);
        if (member) initial.push({ assetId: id, memberName: name, ...member });
      }
      this.#pendingInitial.set(id, initial);
    }
  }

  reset(clear: boolean): void {
    this.#pendingInitial.clear();
    if (clear) {
      this.#flows.length = 0;
      return;
    }
    for (const [i, flow] of this.#flows.entries())
      this.#flows[i] = buildFlow(flow.config, flow.shifts, flow.env, this.#now);
    this.step(0, this.#now, []);
  }
  remove(id: string): void {
    for (let i = this.#flows.length - 1; i >= 0; i--) {
      const flow = this.#flows[i];
      if (!flow || !stationsOf(flow).some((s) => s.id === id)) continue;
      for (const s of stationsOf(flow)) this.#pendingInitial.delete(s.id);
      this.#flows.splice(i, 1);
    }
  }

  step(dt: number, end: number, delta: MemberChanged[]): void {
    for (const initial of this.#pendingInitial.values()) delta.push(...initial);
    this.#pendingInitial.clear();
    for (const flow of this.#flows) {
      const stations = stationsOf(flow);
      if (stations.some((s) => !this.runtime.hasAsset(s.id))) continue;
      const feeder = flow.config.power_available;
      const signal =
        feeder && this.runtime.getAssets().get(feeder.asset)?.members.get(feeder.member);
      const powered =
        !feeder ||
        (signal?.quality === "good" &&
          (signal.value === true ||
            (typeof signal.value === "number" &&
              Number.isFinite(signal.value) &&
              signal.value > 0.5)));
      for (const s of stations) {
        s.effects = flow.env.effectsOf(s.id, s.stage.config.scrap_rate);
        if (!powered) s.effects = { ...s.effects, stop: "power_loss" };
        const control = s.stage.config.mode === "hold" ? s.stage.config.control : undefined;
        s.uncontrolled =
          !!control &&
          (flow.env.hasFault(s.id, control.faults) ||
            (control.member !== undefined && flow.env.isOn(s.id, control.member)));
      }
      let time = end - dt;
      settle(flow, time);
      while (time < end - EPS) {
        const next = Math.min(end, nextEvent(flow, time));
        advance(flow, next - time);
        time = next;
        settle(flow, time);
      }
      for (const s of stations) this.#publish(flow, s, end, delta);
    }
    this.#now = end;
  }
  #publish(flow: Flow, s: FlowStation, time: number, delta: MemberChanged[]): void {
    const node = this.runtime.getAssets().get(s.id);
    if (node)
      publishMembers(
        node,
        stationValues(flow, s, time),
        s.stage.config.mode === "hold" ? roomRuns(s) : s.state === "running",
        time,
        delta,
      );
  }

  summary(): readonly LineSummary[] {
    return this.#flows.map((flow) => ({
      line: flow.name,
      stations: stationsOf(flow).map((s) => ({
        id: s.id,
        state: s.state,
        good: s.good >>> 0,
        scrap: Math.round(s.scrap) >>> 0,
      })),
      buffers: flow.stages
        .filter((stage) => stage.upstream.length > 0)
        .map((stage) => ({
          after: stage.upstream[0]?.stations[0]?.id ?? "",
          level: wholeUnits(unitsOf(stage.buffer)),
          capacity: Math.max(1, wholeUnits(stage.config.buffer?.capacity ?? 1)),
        })),
    }));
  }

  /** Per-lot unit ledgers of one flow, oldest lot first (diagnostics and tests). */
  lots(name: string): readonly LotReport[] {
    const flow = this.#flows.find((f) => f.name === name);
    if (!flow) return [];
    return flow.lots.map((lot) => ({
      lot: lot.id,
      seq: lot.seq,
      product: lot.product.code,
      created: lot.created,
      flagged: lot.flagged,
      busy: flow.stages.some((s) =>
        s.stations.some((st) => st.work?.lot === lot || st.openLot === lot),
      ),
      qa: new Map([...lot.qa].map(([stage, qa]) => [stage, qa.status])),
      stages: new Map(
        flow.stages.map((stage) => {
          const ledger = lot.ledger.get(stage.id);
          const of = (runs: typeof stage.buffer) =>
            runs.filter((r) => r.lot === lot).reduce((n, r) => n + r.units, 0);
          return [
            stage.id,
            {
              ...(ledger ?? emptyLedger()),
              buffered: of(stage.buffer),
              held: of(stage.room),
            },
          ] as const;
        }),
      ),
    }));
  }
}
