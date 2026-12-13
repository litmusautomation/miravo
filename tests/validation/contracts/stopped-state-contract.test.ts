import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine, parseCondition } from "../../../packages/core/src/fault-engine.ts";
import { createGenerator } from "../../../packages/core/src/generators/index.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import { collectExpressionRefs, parseExpression } from "../../../packages/shared/src/expression.ts";
import type {
  AssetModel,
  GateGenerator,
  GeneratorConfig,
  Member,
  MemberScalar,
  RuntimeBinding,
} from "../../../packages/shared/src/types.ts";

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");
const SEED = 42;
const TICK_MS = 1000;
const CONDITION_STABILITY_TICKS = 120;

interface SimStack {
  readonly graph: AssetGraph;
  readonly model: AssetModel;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
}

interface StoppedModelCase {
  readonly name: string;
  readonly path: string;
  readonly stopAnchors: readonly string[];
  readonly settleTicks: number;
  readonly setStopped: (runtime: AssetRuntime, assetId: string) => void;
}

interface GateContract {
  readonly memberName: string;
  readonly disabledValue: MemberScalar;
  readonly enabledMember: string;
}

interface NestedGateContract {
  readonly hostMemberName: string;
  readonly generatorPath: string;
  readonly disabledValue: MemberScalar;
  readonly enabledMember: string;
  readonly config: GateGenerator;
}

type ParsedCondition = NonNullable<ReturnType<typeof parseCondition>>;

function modelPath(name: string): string {
  return resolve(MODELS_DIR, `${name}.asset.yaml`);
}

const MODEL_CASES: readonly StoppedModelCase[] = [
  {
    name: "ac-induction-motor",
    path: modelPath("ac-induction-motor"),
    stopAnchors: ["run_command", "speed_setpoint"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "speed_setpoint", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "air-compressor",
    path: modelPath("air-compressor"),
    stopAnchors: ["run_command"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "belt-conveyor",
    path: modelPath("belt-conveyor"),
    stopAnchors: ["run_command", "speed_setpoint"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "speed_setpoint", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "centrifugal-pump",
    path: modelPath("centrifugal-pump"),
    stopAnchors: ["run_command", "speed_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "speed_command", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "diesel-generator",
    path: modelPath("diesel-generator"),
    stopAnchors: ["run_command", "load_setpoint"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
      runtime.setMemberValue(assetId, "load_setpoint", 0);
    },
  },
  {
    name: "hot-water-boiler",
    path: modelPath("hot-water-boiler"),
    stopAnchors: ["run_command", "firing_schedule"],
    settleTicks: 240,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "firing_schedule", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "hvac-rtu",
    path: modelPath("hvac-rtu"),
    stopAnchors: ["run_command", "occupied_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
      runtime.setMemberValue(assetId, "occupied_command", false);
    },
  },
  {
    name: "cleanroom-zone",
    path: modelPath("cleanroom-zone"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "heat-substation",
    path: modelPath("heat-substation"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "cold-room",
    path: modelPath("cold-room"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "dry-room",
    path: modelPath("dry-room"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "variable-frequency-drive",
    path: modelPath("variable-frequency-drive"),
    stopAnchors: ["run_command"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "flow-control-valve",
    path: modelPath("flow-control-valve"),
    stopAnchors: ["position_setpoint"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "position_setpoint", 0);
    },
  },
  {
    name: "storage-tank",
    path: modelPath("storage-tank"),
    stopAnchors: ["fill_command", "outlet_valve_position"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "fill_command", false);
      runtime.setMemberValue(assetId, "outlet_valve_position", 0);
    },
  },
  {
    name: "cnc-spindle",
    path: modelPath("cnc-spindle"),
    stopAnchors: ["run_command"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "hydraulic-press",
    path: modelPath("hydraulic-press"),
    stopAnchors: ["run_command"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "industrial-robot",
    path: modelPath("industrial-robot"),
    stopAnchors: ["run_command"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "industrial-chiller",
    path: modelPath("industrial-chiller"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "cooling-tower",
    path: modelPath("cooling-tower"),
    stopAnchors: ["run_command"],
    settleTicks: 120,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "rotary-die-cutter",
    path: modelPath("rotary-die-cutter"),
    stopAnchors: ["run_command", "speed_setpoint"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "speed_setpoint", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "pouching-machine",
    path: modelPath("pouching-machine"),
    stopAnchors: ["run_command", "rate_setpoint"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "rate_setpoint", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "cartoner",
    path: modelPath("cartoner"),
    stopAnchors: ["run_command", "rate_setpoint"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "rate_setpoint", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "case-packer",
    path: modelPath("case-packer"),
    stopAnchors: ["run_command", "rate_setpoint"],
    settleTicks: 60,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "rate_setpoint", 0);
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "dispensing-booth",
    path: modelPath("dispensing-booth"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "process-kettle",
    path: modelPath("process-kettle"),
    stopAnchors: ["run_command"],
    settleTicks: 120,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "vacuum-planetary-mixer",
    path: modelPath("vacuum-planetary-mixer"),
    stopAnchors: ["run_command"],
    settleTicks: 120,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "slot-die-coater",
    path: modelPath("slot-die-coater"),
    stopAnchors: ["run_command"],
    settleTicks: 120,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "curing-room",
    path: modelPath("curing-room"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
  {
    name: "purified-water-system",
    path: modelPath("purified-water-system"),
    stopAnchors: ["run_command"],
    settleTicks: 80,
    setStopped(runtime, assetId) {
      runtime.setMemberValue(assetId, "run_command", false);
    },
  },
];

async function createModelStack(path: string, seed = SEED): Promise<SimStack> {
  const model = await loadAssetModel(path);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const rng = createSeededRNG(seed);
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, rng, lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.spawn(model.model.name, 1);
  return { graph, model, runtime, scheduler };
}

function getAssetId(graph: AssetGraph): string {
  const [assetId] = graph.getNodes().keys();
  if (!assetId) throw new Error("No asset found");
  return assetId;
}

function getObservedValue(graph: AssetGraph, assetId: string, memberName: string): MemberScalar {
  const value = graph.getNode(assetId)?.members.get(memberName)?.value;
  if (value === undefined) {
    throw new Error(`Missing observed value for "${memberName}" on "${assetId}".`);
  }
  return value;
}

function getProcessValue(graph: AssetGraph, assetId: string, memberName: string): MemberScalar {
  const value = graph.getNode(assetId)?.previousProcessValues.get(memberName);
  if (value === undefined) {
    throw new Error(`Missing process value for "${memberName}" on "${assetId}".`);
  }
  return value;
}

function getBooleanValue(graph: AssetGraph, assetId: string, memberName: string): boolean {
  const value = getObservedValue(graph, assetId, memberName);
  if (typeof value !== "boolean") {
    throw new Error(`Expected Boolean member "${memberName}", got ${String(value)}.`);
  }
  return value;
}

function getNumericConditionValue(graph: AssetGraph, assetId: string, memberName: string): number {
  const processValue = graph.getNode(assetId)?.previousProcessValues.get(memberName);
  if (typeof processValue === "number") return processValue;

  const observedValue = getObservedValue(graph, assetId, memberName);
  if (typeof observedValue === "number") return observedValue;

  throw new Error(`Condition member "${memberName}" is not numeric.`);
}

function runTicks(scheduler: Scheduler, ticks: number): void {
  for (let i = 0; i < ticks; i++) {
    scheduler.tick();
  }
}

function evaluateParsedCondition(
  graph: AssetGraph,
  assetId: string,
  condition: ParsedCondition,
): boolean {
  return condition.every((clause) => {
    const value = getNumericConditionValue(graph, assetId, clause.memberName);
    if (clause.operator === "<") return value < clause.threshold;
    return value > clause.threshold;
  });
}

function collectGeneratorDependencies(generator: GeneratorConfig, deps: Set<string>): void {
  if ("expression" in generator && typeof generator.expression === "string") {
    const refs = collectExpressionRefs(parseExpression(generator.expression));
    for (const member of refs.members) deps.add(member);
    for (const member of refs.previousMembers) deps.add(member);
    return;
  }
  switch (generator.type) {
    case "correlated":
      deps.add(generator.source);
      return;
    case "gate":
      deps.add(generator.enabled_member);
      collectInputDependencies(generator.input, deps);
      return;
    case "first-order-lag":
    case "second-order":
    case "transport-delay":
    case "slew-rate-limiter":
    case "integrator":
    case "hysteresis-relay":
      collectInputDependencies(generator.input, deps);
      return;
    case "weighted-sum":
      for (const term of generator.terms) {
        collectInputDependencies(term.input, deps);
      }
      return;
    case "health-dependent":
      for (const stageGenerator of Object.values(generator.stages)) {
        collectGeneratorDependencies(stageGenerator, deps);
      }
      return;
    case "chirp":
    case "impulse":
    case "mean-reverting-noise":
    case "noise":
    case "ramp":
    case "random-walk":
    case "sine":
    case "state-machine":
    case "step":
    case "timetable":
    case "waveform":
      return;
    default: {
      const exhaustive: never = generator;
      void exhaustive;
    }
  }
}

function collectInputDependencies(
  input: GeneratorConfig["type"] extends never
    ? never
    : { member: string } | { param: string } | { generator: GeneratorConfig },
  deps: Set<string>,
): void {
  if ("member" in input) {
    deps.add(input.member);
    return;
  }

  if ("generator" in input) {
    collectGeneratorDependencies(input.generator, deps);
  }
}

function collectBindingDependencies(binding: RuntimeBinding, deps: Set<string>): void {
  switch (binding.type) {
    case "threshold":
    case "availability-state":
      deps.add(binding.member);
      return;
    case "active-fault-code":
    case "fault-active":
    case "fault-count":
    case "health-state":
    case "lifecycle-stage":
      return;
    default: {
      const exhaustive: never = binding;
      void exhaustive;
    }
  }
}

function buildDependencyMap(model: AssetModel): ReadonlyMap<string, ReadonlySet<string>> {
  const dependencies = new Map<string, ReadonlySet<string>>();

  for (const [memberName, member] of Object.entries(model.members) as Array<[string, Member]>) {
    const deps = new Set<string>();
    if (member.generator) {
      collectGeneratorDependencies(member.generator, deps);
    }
    if (member.binding) {
      collectBindingDependencies(member.binding, deps);
    }
    dependencies.set(memberName, deps);
  }

  return dependencies;
}

function isStopControlledMember(
  memberName: string,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  stopAnchors: ReadonlySet<string>,
  memo = new Map<string, boolean>(),
  visiting = new Set<string>(),
): boolean {
  if (stopAnchors.has(memberName)) return true;

  const cached = memo.get(memberName);
  if (cached !== undefined) return cached;
  if (visiting.has(memberName)) return false;

  visiting.add(memberName);
  const deps = dependencies.get(memberName);
  let controlled = false;
  if (deps) {
    for (const dep of deps) {
      if (isStopControlledMember(dep, dependencies, stopAnchors, memo, visiting)) {
        controlled = true;
        break;
      }
    }
  }
  visiting.delete(memberName);
  memo.set(memberName, controlled);
  return controlled;
}

function getStopControlledGateContracts(
  model: AssetModel,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  stopAnchors: ReadonlySet<string>,
): GateContract[] {
  const gateContracts: GateContract[] = [];

  for (const [memberName, member] of Object.entries(model.members) as Array<[string, Member]>) {
    const generator = member.generator;
    if (!generator || generator.type !== "gate") continue;

    if (!isStopControlledMember(generator.enabled_member, dependencies, stopAnchors)) {
      continue;
    }

    gateContracts.push({
      memberName,
      disabledValue: generator.disabled_value,
      enabledMember: generator.enabled_member,
    });
  }

  return gateContracts;
}

function collectNestedGateContracts(
  generator: GeneratorConfig,
  memberName: string,
  path: string,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  stopAnchors: ReadonlySet<string>,
  contracts: NestedGateContract[],
): void {
  switch (generator.type) {
    case "gate": {
      if (
        path !== "root" &&
        isStopControlledMember(generator.enabled_member, dependencies, stopAnchors)
      ) {
        contracts.push({
          hostMemberName: memberName,
          generatorPath: path,
          disabledValue: generator.disabled_value,
          enabledMember: generator.enabled_member,
          config: generator,
        });
      }

      if ("generator" in generator.input) {
        collectNestedGateContracts(
          generator.input.generator,
          memberName,
          `${path}.input`,
          dependencies,
          stopAnchors,
          contracts,
        );
      }
      return;
    }
    case "first-order-lag":
    case "second-order":
    case "transport-delay":
    case "slew-rate-limiter":
    case "integrator":
    case "hysteresis-relay":
      if ("generator" in generator.input) {
        collectNestedGateContracts(
          generator.input.generator,
          memberName,
          `${path}.input`,
          dependencies,
          stopAnchors,
          contracts,
        );
      }
      return;
    case "weighted-sum":
      generator.terms.forEach((term, index) => {
        if ("generator" in term.input) {
          collectNestedGateContracts(
            term.input.generator,
            memberName,
            `${path}.terms[${index}]`,
            dependencies,
            stopAnchors,
            contracts,
          );
        }
      });
      return;
    case "health-dependent":
      Object.entries(generator.stages).forEach(([stageName, stageGenerator]) => {
        collectNestedGateContracts(
          stageGenerator,
          memberName,
          `${path}.stages.${stageName}`,
          dependencies,
          stopAnchors,
          contracts,
        );
      });
      return;
    case "chirp":
    case "correlated":
    case "impulse":
    case "mean-reverting-noise":
    case "noise":
    case "ramp":
    case "random-walk":
    case "sine":
    case "state-machine":
    case "step":
    case "timetable":
    case "waveform":
      return;
    default: {
      const exhaustive: never = generator;
      void exhaustive;
    }
  }
}

function getNestedStopControlledGateContracts(
  model: AssetModel,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  stopAnchors: ReadonlySet<string>,
): NestedGateContract[] {
  const contracts: NestedGateContract[] = [];

  for (const [memberName, member] of Object.entries(model.members) as Array<[string, Member]>) {
    if (!member.generator) continue;
    collectNestedGateContracts(
      member.generator,
      memberName,
      "root",
      dependencies,
      stopAnchors,
      contracts,
    );
  }

  return contracts;
}

function getStopControlledFaultConditions(
  model: AssetModel,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  stopAnchors: ReadonlySet<string>,
): ParsedCondition[] {
  const parsedConditions: ParsedCondition[] = [];

  for (const fault of model.faults ?? []) {
    const parsed = fault.trigger.condition ? parseCondition(fault.trigger.condition) : undefined;
    if (!parsed) continue;

    if (
      !parsed.some((clause) => isStopControlledMember(clause.memberName, dependencies, stopAnchors))
    ) {
      continue;
    }

    parsedConditions.push(parsed);
  }

  return parsedConditions;
}

function getNumericParameters(
  parameters: Readonly<Record<string, number | string | boolean>>,
): Record<string, number> {
  const numericParameters: Record<string, number> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (typeof value === "number") {
      numericParameters[key] = value;
    }
  }
  return numericParameters;
}

describe("Validation Contracts: Stopped State", () => {
  for (const modelCase of MODEL_CASES) {
    test(`${modelCase.name}: top-level stop-controlled gates resolve to exact disabled values`, async () => {
      const { graph, model, runtime, scheduler } = await createModelStack(modelCase.path);
      const assetId = getAssetId(graph);
      const stopAnchors = new Set(modelCase.stopAnchors);
      const dependencies = buildDependencyMap(model);
      const gateContracts = getStopControlledGateContracts(model, dependencies, stopAnchors);

      expect(
        gateContracts.length +
          getNestedStopControlledGateContracts(model, dependencies, stopAnchors).length,
      ).toBeGreaterThan(0);

      modelCase.setStopped(runtime, assetId);
      runTicks(scheduler, modelCase.settleTicks);

      for (const gate of gateContracts) {
        expect(getBooleanValue(graph, assetId, gate.enabledMember)).toBe(false);
        expect(getProcessValue(graph, assetId, gate.memberName)).toBe(gate.disabledValue);
        expect(getObservedValue(graph, assetId, gate.memberName)).toBe(gate.disabledValue);
      }
    });

    test(`${modelCase.name}: nested stop-controlled gate nodes resolve to exact disabled values`, async () => {
      const { graph, model, runtime, scheduler } = await createModelStack(modelCase.path);
      const assetId = getAssetId(graph);
      const stopAnchors = new Set(modelCase.stopAnchors);
      const dependencies = buildDependencyMap(model);
      const nestedGateContracts = getNestedStopControlledGateContracts(
        model,
        dependencies,
        stopAnchors,
      );

      modelCase.setStopped(runtime, assetId);
      runTicks(scheduler, modelCase.settleTicks);

      const node = graph.getNode(assetId);
      if (!node) throw new Error(`Missing node "${assetId}".`);

      const memberValues = new Map<string, MemberScalar>();
      for (const [memberName, memberValue] of node.members) {
        memberValues.set(memberName, memberValue.value);
      }

      const numericParameters = getNumericParameters(node.parameters);

      for (const gate of nestedGateContracts) {
        expect(getBooleanValue(graph, assetId, gate.enabledMember)).toBe(false);

        const gateGenerator = createGenerator(
          gate.config,
          model.model.name,
          `${gate.hostMemberName}:${gate.generatorPath}`,
        );
        const generated = gateGenerator.generate({
          tick: 1,
          simulationTime: modelCase.settleTicks,
          parameters: numericParameters,
          memberValues,
          lifecycleStage: node.lifecycleStage,
          activeFaults: node.activeFaults,
          rng: createSeededRNG(SEED),
          dt: TICK_MS / 1000,
        });

        expect(generated).toBe(gate.disabledValue);
      }
    });

    test(`${modelCase.name}: stop-controlled fault conditions stay false while stopped`, async () => {
      const { graph, model, runtime, scheduler } = await createModelStack(modelCase.path);
      const assetId = getAssetId(graph);
      const stopAnchors = new Set(modelCase.stopAnchors);
      const dependencies = buildDependencyMap(model);
      const conditions = getStopControlledFaultConditions(model, dependencies, stopAnchors);

      modelCase.setStopped(runtime, assetId);
      runTicks(scheduler, modelCase.settleTicks);

      for (let i = 0; i < CONDITION_STABILITY_TICKS; i++) {
        scheduler.tick();
        for (const condition of conditions) {
          expect(evaluateParsedCondition(graph, assetId, condition)).toBe(false);
        }
      }
    });
  }
});
