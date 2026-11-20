import { readFileSync } from "node:fs";
import type { AssetModel, EngineeringUnit } from "@miravo/shared";
import { buildTemplateAssetPrefix, templateAlreadyLoadedError } from "@miravo/shared";
import type { AssetNode } from "./asset-graph.ts";
import { AssetGraph } from "./asset-graph.ts";
import { AssetRuntime } from "./asset-runtime.ts";
import { createEngine } from "./engine.ts";
import { createEventBus } from "./event-bus.ts";
import { FaultEngine } from "./fault-engine.ts";
import { LifecycleEngine } from "./lifecycle.ts";
import { createSeededRNG } from "./rng.ts";
import { Scheduler } from "./scheduler.ts";
import type { TemplateLoaderFn } from "./template-registry.ts";

/** Create a pump model with sensible defaults. Override members, lifecycle, faults, or parameters as needed. */
function createPumpModel(overrides?: {
  members?: AssetModel["members"];
  lifecycle?: AssetModel["lifecycle"];
  faults?: AssetModel["faults"];
  parameters?: AssetModel["parameters"];
}): AssetModel {
  return {
    schema_version: "2",
    model: { name: "pump" },
    parameters: overrides?.parameters ?? {
      rated_rpm: { type: "float", default: 1500, unit: "rpm" },
    },
    members: overrides?.members ?? {
      rpm: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "rpm",
        generator: {
          type: "sine",
          center: "$param.rated_rpm",
          amplitude: 50,
          period: 60,
        },
      },
      flow: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "m3/h",
        generator: {
          type: "correlated",
          source: "rpm",
          factor: 0.067,
          offset: 0,
        },
      },
    },
    lifecycle: overrides?.lifecycle ?? {
      stages: [
        { name: "new", duration_hours: [100, 200], effects: {} },
        { name: "normal", duration_hours: [5000, 10000], effects: {} },
      ],
    },
    faults: overrides?.faults,
  };
}

/** Create a minimal AssetNode for unit testing. All fields have sensible defaults. */
function createTestAsset(overrides?: Partial<AssetNode>): AssetNode {
  return {
    id: overrides?.id ?? "pump-001",
    assetType: overrides?.assetType ?? "pump",
    modelNamespace: overrides?.modelNamespace ?? undefined,
    displayName: overrides?.displayName ?? "pump-001",
    browsePath: overrides?.browsePath ?? ["pump-001"],
    display: overrides?.display ?? { headline: [] },
    memberDefs: overrides?.memberDefs ?? new Map(),
    methodDefs: overrides?.methodDefs ?? new Map(),
    members: overrides?.members ?? new Map(),
    parameters: overrides?.parameters ?? {},
    operatingHours: overrides?.operatingHours ?? 0,
    lifecycleStage: overrides?.lifecycleStage ?? "new",
    activeFaults: overrides?.activeFaults ?? new Set(),
    previousMembers: overrides?.previousMembers ?? new Map(),
    previousProcessValues: overrides?.previousProcessValues ?? new Map(),
    randomFaults: overrides?.randomFaults,
  };
}

/** Wire all core components (bus, graph, RNG, lifecycle, faults, runtime) for integration tests. */
function createCoreStack(seed = 42) {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const rng = createSeededRNG(seed);
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, rng, lifecycle, faults);
  return { bus, graph, rng, lifecycle, faults, runtime };
}

/**
 * Wire core stack, register the default pump model, spawn one asset, and
 * return it. Eliminates the repeated 5-line setup pattern in tests that need a
 * live asset to call setParameter or similar asset-level APIs on.
 */
function createSpawnedStack(seed = 42) {
  const stack = createCoreStack(seed);
  stack.runtime.registerModel(createPumpModel());
  const assets = stack.runtime.spawn("pump", 1);
  const asset = assets[0];
  if (!asset) throw new Error("spawn returned no assets");
  return { ...stack, asset: asset };
}

/** Create a scheduler with the core stack wired. Eliminates duplication in scheduler tests. */
function createBareSchedulerStack(timeMultiplier = 1, tickIntervalMs = 1000) {
  const { runtime, graph, lifecycle, faults, bus } = createCoreStack();
  const scheduler = new Scheduler(
    { tickIntervalMs, timeMultiplier },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  return { scheduler, runtime, graph, lifecycle, faults, bus };
}

/** Create a scheduler stack with a pump model registered and one asset spawned. */
function createSchedulerStack(opts?: { model?: Parameters<typeof createPumpModel>[0] }) {
  const stack = createBareSchedulerStack();
  stack.runtime.registerModel(createPumpModel(opts?.model));
  stack.runtime.spawn("pump", 1);
  return stack;
}

const VIBRATION_MEMBER = {
  kind: "variable" as const,
  data_type: "Double" as const,
  access: "read" as const,
  unit: "mm/s",
  generator: { type: "noise" as const, center: 2.5, stddev: 0.3 },
} as const;

const PUMP_MEMBERS_WITH_VIBRATION = {
  rpm: {
    kind: "variable" as const,
    data_type: "Double" as const,
    access: "read" as const,
    unit: "rpm",
    generator: {
      type: "sine" as const,
      center: "$param.rated_rpm",
      amplitude: 50,
      period: 60,
    },
  },
  vibration: VIBRATION_MEMBER,
  flow: {
    kind: "variable" as const,
    data_type: "Double" as const,
    access: "read" as const,
    unit: "m3/h",
    generator: { type: "correlated" as const, source: "rpm", factor: 0.067, offset: 0 },
  },
} satisfies NonNullable<Parameters<typeof createPumpModel>[0]>["members"];

const NOISE_RPM_MEMBER = {
  kind: "variable" as const,
  data_type: "Double" as const,
  access: "read" as const,
  unit: "rpm",
  generator: { type: "noise" as const, center: 1500, stddev: 10 },
} as const;

function brokenWeightedSumMember(unit: EngineeringUnit) {
  return {
    kind: "variable" as const,
    data_type: "Double" as const,
    access: "read" as const,
    unit,
    generator: {
      type: "weighted-sum" as const,
      bias: 0,
      terms: [{ weight: 1, input: { param: "nonexistent_param" } }],
      min: null,
      max: null,
    },
  };
}

const RUNTIME_ERRORING_MODEL = createPumpModel({
  members: { flow: brokenWeightedSumMember("m3/h"), rpm: NOISE_RPM_MEMBER },
});

const ORPHAN_PARAM_MODEL = createPumpModel({
  members: { orphan: brokenWeightedSumMember("pu"), rpm: NOISE_RPM_MEMBER },
});

/** Create a test engine with pump model (rpm + vibration + flow) registered and spawned. */
function createTestEngine(opts?: {
  seed?: number;
  tickIntervalMs?: number;
  pumpCount?: number;
  timeMultiplier?: number;
}) {
  const engine = createEngine({
    factoryName: "test-sim",
    seed: opts?.seed ?? 42,
    tickIntervalMs: opts?.tickIntervalMs ?? 1000,
    timeMultiplier: opts?.timeMultiplier ?? 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel(createPumpModel({ members: PUMP_MEMBERS_WITH_VIBRATION }));
  engine.runtime.spawn("pump", opts?.pumpCount ?? 1);
  return engine;
}

/** Body of a template file read by {@link createTestTemplateLoader}. */
interface TestTemplateFile {
  readonly id: string;
  readonly name: string;
  readonly assets: readonly {
    readonly model: string;
    readonly count: number;
    /** Exact asset id (count 1), like an explicit id in a real template. */
    readonly assetName?: string;
  }[];
}

/**
 * Template loader for engine tests: reads a JSON {@link TestTemplateFile} and spawns
 * `<id>-<modelSeg>-NNN` assets the way the CLI loader does.
 */
function createTestTemplateLoader(): TemplateLoaderFn {
  return (templatePath, runtime, loaded) => {
    const file = JSON.parse(readFileSync(templatePath, "utf-8")) as TestTemplateFile;
    if (loaded.has(file.id)) throw templateAlreadyLoadedError(file.id);
    const assetIds = file.assets.flatMap((assignment) =>
      runtime
        .spawn(assignment.model, assignment.count, {
          ...(assignment.assetName === undefined
            ? { assetPrefix: buildTemplateAssetPrefix(file.id, assignment.model) }
            : { assetName: assignment.assetName }),
          templateId: file.id,
        })
        .map((node) => node.id),
    );
    return {
      templateId: file.id,
      templateName: file.name,
      templatePath,
      assetIds,
      models: [...new Set(file.assets.map((a) => a.model))],
      areas: [{ name: "area", lines: ["line"] }],
      pipes: [],
      connections: [],
    };
  };
}

/** Members for lifecycle tests: vibration + flow (noise). */
export const LIFECYCLE_PUMP_MEMBERS = {
  vibration: VIBRATION_MEMBER,
  flow: {
    kind: "variable" as const,
    data_type: "Double" as const,
    access: "read" as const,
    unit: "m3/h",
    generator: { type: "noise" as const, center: 100, stddev: 5 },
  },
} satisfies NonNullable<Parameters<typeof createPumpModel>[0]>["members"];

export {
  createBareSchedulerStack,
  createCoreStack,
  createPumpModel,
  createSchedulerStack,
  createSpawnedStack,
  createTestAsset,
  createTestEngine,
  createTestTemplateLoader,
  ORPHAN_PARAM_MODEL,
  RUNTIME_ERRORING_MODEL,
  type TestTemplateFile,
};
