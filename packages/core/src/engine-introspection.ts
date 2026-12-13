import type {
  AssetDetail,
  AssetDetailSnapshot,
  AvailableAdapter,
  LoadedTemplate,
  Medium,
  ModelSchema,
  PlantConnection,
} from "@miravo/shared";
import type { RegisteredAdapter } from "./adapter-manager.ts";
import { buildAssetControls, serializeMethodDef } from "./asset-controls.ts";
import type { AssetGraph, AssetNode } from "./asset-graph.ts";
import type { AssetRuntime } from "./asset-runtime.ts";
import type { EventLog, EventLogQuery, EventLogResult } from "./event-log.ts";
import { resolveInputPorts } from "./input-ports.ts";
import type { LineSummary } from "./line/runtime.ts";
import type { Scheduler } from "./scheduler.ts";

export interface EngineCoreMetrics {
  readonly state: "idle" | "running" | "paused" | "stopped";
  readonly tickCount: number;
  readonly simulationTimeSeconds: number;
  /** Simulated seconds at which the engine pauses itself (`--run-for`). Absent when unset. */
  readonly pauseAtSimulationSeconds?: number;
  readonly assetCount: number;
  readonly memberValueCount: number;
  readonly quarantinedAssetCount: number;
  readonly engineErrorsCount: number;
  /** Most recent `engine:error` (context and message). Absent until one occurs. */
  readonly lastEngineError?: { readonly context: string; readonly message: string };
  /** Ticks whose wall-clock time exceeded the overrun threshold. A warning, not counted in `engineErrorsCount`. */
  readonly tickOverrunsCount: number;
  readonly circuitBreakerTripsCount: number;
  /** Wall-clock milliseconds since engine.start(). 0 before start. */
  readonly uptimeMs: number;
  /** Measured ticks per second over a rolling window. 0 before first tick. */
  readonly actualTicksPerSecond: number;
}

export interface EngineAdapterMetrics {
  readonly name: string;
  readonly metrics: import("@miravo/shared").AdapterMetrics;
}

/** Fleet-level aggregations computed from asset state. */
export interface FleetMetrics {
  readonly modelBreakdown: ReadonlyArray<{ model: string; count: number }>;
  readonly lifecycleBreakdown: Readonly<Record<string, number>>;
  readonly activeFaultCount: number;
  readonly faultBreakdown: ReadonlyArray<{ fault: string; count: number }>;
}

export interface EngineMetricsSnapshot {
  readonly factoryName: string;
  readonly core: EngineCoreMetrics;
  readonly fleet: FleetMetrics;
  readonly adapters: ReadonlyArray<EngineAdapterMetrics>;
}

/** Structural snapshot: what the engine is running (models, assets, config). */
export interface EngineStateSnapshot {
  readonly lines?: readonly LineSummary[];
  readonly factoryName: string;
  readonly models: ReadonlyArray<{
    readonly name: string;
    readonly memberCount: number;
    readonly faultCount: number;
    readonly faultNames: readonly string[];
    readonly hasLifecycle: boolean;
  }>;
  readonly assets: ReadonlyArray<{
    readonly id: string;
    readonly model: string;
    readonly browsePath: readonly string[];
    readonly lifecycleStage: string;
    readonly operatingHours: number;
    readonly activeFaults: readonly string[];
    readonly isQuarantined: boolean;
    readonly production?: Readonly<Record<string, number | string | boolean>>;
  }>;
  readonly config: {
    readonly seed: number;
    readonly tickIntervalMs: number;
    readonly timeMultiplier: number;
    readonly adapters: readonly string[];
    readonly template?: {
      readonly name: string;
      readonly path: string;
    };
  };
  readonly availableAdapters?: readonly AvailableAdapter[];
}

function computeAllAssetMetrics(
  runtime: AssetRuntime,
  scheduler: Scheduler,
): {
  fleet: FleetMetrics;
  quarantinedAssetCount: number;
  memberValueCount: number;
} {
  const modelCounts = new Map<string, number>();
  const lifecycleCounts = new Map<string, number>();
  const faultCounts = new Map<string, number>();
  let activeFaultCount = 0;
  let quarantinedAssetCount = 0;
  let memberValueCount = 0;

  for (const [assetId, node] of runtime.getAssets()) {
    if (scheduler.isQuarantined(assetId)) quarantinedAssetCount++;
    memberValueCount += node.members.size;

    modelCounts.set(node.assetType, (modelCounts.get(node.assetType) ?? 0) + 1);

    const stage = node.lifecycleStage;
    lifecycleCounts.set(stage, (lifecycleCounts.get(stage) ?? 0) + 1);

    for (const fault of node.activeFaults) {
      activeFaultCount++;
      faultCounts.set(fault, (faultCounts.get(fault) ?? 0) + 1);
    }
  }

  return {
    fleet: {
      modelBreakdown: [...modelCounts].map(([model, count]) => ({ model, count })),
      lifecycleBreakdown: Object.fromEntries(lifecycleCounts),
      activeFaultCount,
      faultBreakdown: [...faultCounts].map(([fault, count]) => ({ fault, count })),
    },
    quarantinedAssetCount: quarantinedAssetCount,
    memberValueCount,
  };
}

function stationMembers(
  names: ReadonlySet<string>,
  members: AssetNode["members"],
): Record<string, number | string | boolean> {
  return Object.fromEntries(
    [...members].filter(([name]) => names.has(name)).map(([name, member]) => [name, member.value]),
  );
}

function measureTickRate(recentTickTimestamps: readonly number[]): number {
  if (recentTickTimestamps.length < 2) return 0;
  const first = recentTickTimestamps[0];
  const last = recentTickTimestamps[recentTickTimestamps.length - 1];
  if (first === undefined || last === undefined) return 0;
  const elapsed = last - first;
  if (elapsed <= 0) return 0;
  return ((recentTickTimestamps.length - 1) / elapsed) * 1000;
}

interface GetMetricsParams {
  readonly factoryName: string;
  readonly engineState: "idle" | "running" | "paused" | "stopped";
  readonly startedAtMs: number;
  readonly engineErrorsCount: number;
  readonly lastEngineError: { readonly context: string; readonly message: string } | undefined;
  readonly tickOverrunsCount: number;
  readonly circuitBreakerTripsCount: number;
  readonly recentTickTimestamps: readonly number[];
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly adapters: readonly RegisteredAdapter[];
}

export function getMetrics(params: GetMetricsParams): EngineMetricsSnapshot {
  const {
    factoryName,
    engineState,
    startedAtMs,
    engineErrorsCount,
    lastEngineError,
    tickOverrunsCount,
    circuitBreakerTripsCount,
    recentTickTimestamps,
    runtime,
    scheduler,
    adapters,
  } = params;

  const { fleet, quarantinedAssetCount, memberValueCount } = computeAllAssetMetrics(
    runtime,
    scheduler,
  );
  const pauseTarget = scheduler.getPauseTarget();
  const uptimeMs = startedAtMs > 0 ? performance.now() - startedAtMs : 0;

  return {
    factoryName: factoryName,
    core: {
      state: engineState,
      tickCount: scheduler.getTickCount(),
      simulationTimeSeconds: scheduler.getSimulationTime(),
      ...(pauseTarget !== null ? { pauseAtSimulationSeconds: pauseTarget } : {}),
      assetCount: runtime.getAssetCount(),
      memberValueCount,
      quarantinedAssetCount: quarantinedAssetCount,
      engineErrorsCount,
      ...(lastEngineError ? { lastEngineError } : {}),
      tickOverrunsCount,
      circuitBreakerTripsCount,
      uptimeMs,
      actualTicksPerSecond: measureTickRate(recentTickTimestamps),
    },
    fleet,
    adapters: adapters.map(({ adapter }) => ({
      name: adapter.name,
      metrics: adapter.getMetrics(),
    })),
  };
}

interface GetStateParams {
  readonly factoryName: string;
  readonly seed: number;
  readonly tickIntervalMs: number;
  readonly templateMetadata?: { readonly name: string; readonly path: string } | undefined;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly adapters: readonly RegisteredAdapter[];
  getAvailableAdapters(): readonly AvailableAdapter[];
}

export function getState(params: GetStateParams): EngineStateSnapshot {
  const {
    factoryName,
    seed,
    tickIntervalMs,
    templateMetadata,
    runtime,
    scheduler,
    adapters,
    getAvailableAdapters,
  } = params;

  const models: EngineStateSnapshot["models"] = [...runtime.getModels().values()].map((m) => ({
    name: m.name,
    memberCount: m.members.length,
    faultCount: m.faults?.length ?? 0,
    faultNames: m.faults?.map((f) => f.name) ?? [],
    hasLifecycle: m.lifecycle !== undefined && m.lifecycle.stages.length > 0,
  }));

  const assets: EngineStateSnapshot["assets"] = [...runtime.getAssets()].map(([id, node]) => ({
    id,
    model: node.assetType,
    browsePath: [...node.browsePath],
    lifecycleStage: node.lifecycleStage,
    operatingHours: node.operatingHours,
    activeFaults: [...node.activeFaults],
    isQuarantined: scheduler.isQuarantined(id),
    ...(runtime.lines.isStation(id)
      ? { production: stationMembers(runtime.lines.stationMemberNames(id), node.members) }
      : {}),
  }));

  return {
    factoryName: factoryName,
    models,
    assets: assets,
    lines: runtime.lines.summary(),
    config: {
      seed,
      tickIntervalMs,
      timeMultiplier: scheduler.getTimeMultiplier(),
      adapters: adapters.map(({ adapter }) => adapter.name),
      ...(templateMetadata ? { template: templateMetadata } : {}),
    },
    availableAdapters: getAvailableAdapters(),
  };
}

interface GetAssetDetailParams {
  readonly id: string;
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
}

/** Display data for every asset (name, member values in model order, input bindings) for the runtime snapshot. */
export function getAssetDetails(graph: AssetGraph, runtime: AssetRuntime): AssetDetailSnapshot[] {
  const details: AssetDetailSnapshot[] = [];
  for (const node of graph.getNodes().values()) {
    const members: AssetDetailSnapshot["members"] = [];
    for (const [name, mv] of node.members) {
      const memberDef = node.memberDefs.get(name);
      members.push({
        name,
        value: mv.value,
        quality: mv.quality,
        unit: memberDef?.unit ?? null,
        kind: memberDef?.kind ?? "variable",
        dataType: memberDef?.dataType ?? "Double",
        ...(memberDef?.euRange !== undefined ? { range: [...memberDef.euRange] } : {}),
      });
    }
    const inputs = Object.entries(node.inputBindings ?? {}).flatMap(([port, bindings]) =>
      bindings.map((binding) => ({
        port,
        asset: binding.asset,
        member: binding.member,
        ...(binding.flow !== undefined ? { flow: binding.flow } : {}),
        ...(binding.medium !== undefined ? { medium: binding.medium } : {}),
      })),
    );
    details.push({
      id: node.id,
      name: node.displayName,
      display: { headline: [...node.display.headline] },
      members,
      inputs,
      ...buildAssetControls(node, runtime.getModel(node.assetType)),
    });
  }
  return details;
}

function sourcesOf(
  bindings: readonly { readonly asset: string; readonly member: string }[] | undefined,
): readonly { readonly asset: string; readonly member: string }[] {
  return (bindings ?? []).map(({ asset, member }) => ({ asset, member }));
}

export function getAssetDetail(params: GetAssetDetailParams): AssetDetail | undefined {
  const { id, graph, runtime, scheduler } = params;
  const node = graph.getNode(id);
  if (!node) return undefined;

  const model = runtime.getModel(node.assetType);

  const inputs: Record<string, AssetDetail["inputs"][string]> = {};
  if (model?.inputs) {
    const resolved = resolveInputPorts(node, runtime);
    for (const [name, def] of Object.entries(model.inputs)) {
      const sources = sourcesOf(node.inputBindings?.[name]);
      inputs[name] = {
        value: resolved.get(name) ?? def.default,
        default: def.default,
        ...(def.unit ? { unit: def.unit } : {}),
        binding: sources[0] ?? null,
        sources,
      };
    }
  }

  const members: Record<string, AssetDetail["members"][string]> = {};
  for (const [name, mv] of node.members) {
    const memberDef = node.memberDefs.get(name);
    members[name] = {
      value: mv.value,
      quality: mv.quality,
      timestamp: mv.timestamp,
      meta: {
        kind: memberDef?.kind ?? "variable",
        dataType: memberDef?.dataType ?? "Double",
        access: memberDef?.access ?? "read",
        unit: memberDef?.unit ?? null,
        euRange: memberDef?.euRange ?? null,
      },
    };
  }

  const methods: Record<string, AssetDetail["methods"][string]> = {};
  for (const [name, def] of node.methodDefs) {
    methods[name] = serializeMethodDef(def);
  }

  return {
    id: node.id,
    assetType: node.assetType,
    browsePath: [...node.browsePath],
    lifecycleStage: node.lifecycleStage,
    operatingHours: node.operatingHours,
    activeFaults: [...node.activeFaults],
    isQuarantined: scheduler.isQuarantined(id),
    ...buildAssetControls(node, model),
    inputs,
    members,
    methods,
  };
}

interface GetModelSchemaParams {
  readonly name: string;
  readonly runtime: AssetRuntime;
}

export function getModelSchema(params: GetModelSchemaParams): ModelSchema | undefined {
  const { name, runtime } = params;
  const model = runtime.getModel(name);
  if (!model) return undefined;

  const parameters: Record<
    string,
    { type: string; default: number | string | boolean; unit?: string }
  > = {};
  if (model.parameters) {
    for (const [pName, def] of Object.entries(model.parameters)) {
      parameters[pName] = {
        type: def.type,
        default: def.default,
        ...(def.unit ? { unit: def.unit } : {}),
      };
    }
  }

  const inputs: Record<string, NonNullable<ModelSchema["inputs"]>[string]> = {};
  for (const [pName, def] of Object.entries(model.inputs ?? {})) {
    inputs[pName] = {
      default: def.default,
      ...(def.unit ? { unit: def.unit } : {}),
      ...(def.description ? { description: def.description } : {}),
    };
  }

  const members: Record<string, ModelSchema["members"][string]> = {};
  for (const [mName, def] of model.memberDefs) {
    members[mName] = {
      kind: def.kind,
      dataType: def.dataType,
      access: def.access,
      unit: def.unit ?? null,
      euRange: def.euRange ?? null,
      default: null,
    };
  }

  const methods: Record<string, ModelSchema["methods"][string]> = {};
  for (const [mName, def] of model.methodDefs) {
    methods[mName] = serializeMethodDef(def);
  }

  return {
    name: model.name,
    description: model.description ?? null,
    parameters,
    inputs,
    members,
    methods,
    faults: model.faults?.map((f) => f.name) ?? [],
    lifecycle: model.lifecycle
      ? {
          stages: model.lifecycle.stages.map((s) => s.name),
          totalHours: model.lifecycle.stages.reduce((sum, s) => sum + s.duration_hours[1], 0),
        }
      : null,
  };
}

export function getEventLog(eventLog: EventLog, query?: EventLogQuery): EventLogResult {
  return eventLog.getEvents(query);
}

export function getLoadedTemplates(
  templates: readonly LoadedTemplate[],
  runtime: AssetRuntime,
): readonly LoadedTemplate[] {
  const liveIds = new Map<string, string[]>();
  for (const [id, node] of runtime.getAssets()) {
    if (node.templateId === undefined) continue;
    const ids = liveIds.get(node.templateId) ?? [];
    ids.push(id);
    liveIds.set(node.templateId, ids);
  }
  return templates.map((template) => {
    const assetIds = liveIds.get(template.templateId) ?? [];
    return { ...template, assetIds, connections: connectionsOf(template, assetIds, runtime) };
  });
}

function connectionsOf(
  template: LoadedTemplate,
  assetIds: readonly string[],
  runtime: AssetRuntime,
): PlantConnection[] {
  const ids = new Set(assetIds);
  const out = new Map<string, PlantConnection>();
  const add = (from: string, to: string, medium: Medium, kind: PlantConnection["kind"]): void => {
    const key = `${from}\u0000${to}\u0000${medium}`;
    if (from !== to && ids.has(from) && ids.has(to) && !out.has(key))
      out.set(key, { from, to, medium, kind });
  };
  for (const id of assetIds) {
    for (const binding of Object.values(runtime.getAsset(id)?.inputBindings ?? {}).flat()) {
      if (binding.flow === undefined || binding.medium === undefined) continue;
      if (binding.flow === "in") add(binding.asset, id, binding.medium, "bound");
      else add(id, binding.asset, binding.medium, "bound");
    }
  }
  for (const pipe of template.pipes) add(pipe.from, pipe.to, pipe.medium, "declared");
  return [...out.values()];
}
