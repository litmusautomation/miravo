import { describe, expect, test } from "bun:test";
import type { AssetGraphDelta, AssetModel, PersistedAsset } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { AssetGraph } from "./asset-graph.ts";
import { AssetRuntime } from "./asset-runtime.ts";
import { createEventBus } from "./event-bus.ts";
import { FaultEngine } from "./fault-engine.ts";
import { LifecycleEngine } from "./lifecycle.ts";
import { createSeededRNG } from "./rng.ts";
import { Scheduler } from "./scheduler.ts";
import {
  createBareSchedulerStack,
  createCoreStack,
  createPumpModel,
  createSchedulerStack,
  ORPHAN_PARAM_MODEL,
  RUNTIME_ERRORING_MODEL,
} from "./test-fixtures.ts";

const ALWAYS_ON_FAULT_MODEL = createPumpModel({
  faults: [
    {
      name: "always_on",
      trigger: { rate_per_hour: 1e9 },
      effects: { rpm: { multiplier: 1.1 } },
    },
  ],
});

const OUT_OF_BAND_SPEEDS = [1, 10];

const OVERSPEED_FAULT = {
  name: "overspeed",
  trigger: { rate_per_hour: 0, condition: "rpm > 99999" },
  effects: { rpm: { multiplier: 1.5, duration_s: 3 } },
};

function createBootstrapStatusModel(runCommandDefault = true): AssetModel {
  return {
    schema_version: "2",
    model: { name: "bootstrap-status" },
    members: {
      run_command: {
        kind: "variable",
        data_type: "Boolean",
        access: "readwrite",
        default: runCommandDefault,
      },
      speed_command: {
        kind: "variable",
        data_type: "Double",
        access: "readwrite",
        default: 100,
      },
      speed_reference: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: {
          type: "gate",
          enabled_member: "run_command",
          disabled_value: 0,
          input: { member: "speed_command" },
        },
      },
      running: {
        kind: "variable",
        data_type: "Boolean",
        access: "read",
        binding: {
          type: "threshold",
          member: "speed_reference",
          operator: ">",
          threshold: 50,
        },
        default: false,
      },
      health_state: {
        kind: "variable",
        data_type: "String",
        access: "read",
        binding: { type: "health-state" },
        default: "faulted",
      },
      availability_state: {
        kind: "variable",
        data_type: "String",
        access: "read",
        binding: {
          type: "availability-state",
          member: "speed_reference",
          operator: ">",
          threshold: 50,
          running_state: "running",
          stopped_state: "stopped",
          faulted_state: "faulted",
        },
        default: "stopped",
      },
    },
  };
}

function createBootstrapObservationModel(): AssetModel {
  return {
    schema_version: "2",
    model: { name: "bootstrap-observation" },
    members: {
      gap_sensor: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "pu",
        eu_range: [0, 100],
        generator: {
          type: "step",
          values: [42, 42],
          interval: 60,
        },
        observation_effects: [{ type: "gap", probability: 1, duration: 2 }],
      },
      outlier_sensor: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "pu",
        eu_range: [0, 100],
        generator: {
          type: "step",
          values: [50, 50],
          interval: 60,
        },
        observation_effects: [{ type: "outlier", probability: 1, magnitude: 0.1 }],
      },
      burst_sensor: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "pu",
        eu_range: [0, 100],
        generator: {
          type: "step",
          values: [60, 60],
          interval: 60,
        },
        observation_effects: [{ type: "noise_burst", probability: 1, duration: 2, strength: 0.1 }],
      },
    },
  };
}

function expectNodeHasRpmValue(graph: InstanceType<typeof AssetGraph>, nodeId: string): void {
  const node = graph.getNode(nodeId);
  const rpmValue = node?.members.get("rpm");
  expect(rpmValue).toBeDefined();
  expect(typeof rpmValue?.value).toBe("number");
}

describe("Scheduler", () => {
  test("constructor rejects tickIntervalMs below 10ms", () => {
    const { runtime, graph, lifecycle, faults, bus } = createCoreStack();
    const createInvalidScheduler = (): Scheduler =>
      new Scheduler(
        { tickIntervalMs: 0, timeMultiplier: 1 },
        runtime,
        graph,
        lifecycle,
        faults,
        bus,
      );

    expect(createInvalidScheduler).toThrow(MiravoError);
    let captured: MiravoError | undefined;
    try {
      createInvalidScheduler();
    } catch (err) {
      if (err instanceof MiravoError) captured = err;
    }
    expect(captured?.fix).toContain("tickIntervalMs");
  });

  test("constructor rejects non-positive timeMultiplier", () => {
    const { runtime, graph, lifecycle, faults, bus } = createCoreStack();
    const createInvalidScheduler = (): Scheduler =>
      new Scheduler(
        { tickIntervalMs: 1000, timeMultiplier: 0 },
        runtime,
        graph,
        lifecycle,
        faults,
        bus,
      );

    expect(createInvalidScheduler).toThrow(MiravoError);
    let captured: MiravoError | undefined;
    try {
      createInvalidScheduler();
    } catch (err) {
      if (err instanceof MiravoError) captured = err;
    }
    expect(captured?.fix).toContain("timeMultiplier");
  });

  function assertListenerErrorRecovery(opts: {
    throwingEvent: "tick:complete" | "fault:triggered";
    model: ReturnType<typeof createPumpModel>;
  }): { tickEvents: number; engineErrors: number } {
    const { scheduler, runtime, bus } = createBareSchedulerStack(1, 10);
    runtime.registerModel(opts.model);
    runtime.spawn("pump", 1);

    let tickEvents = 0;
    let engineErrors = 0;
    let shouldThrow = true;

    if (opts.throwingEvent === "tick:complete") {
      bus.on("tick:complete", () => {
        tickEvents++;
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error("listener exploded");
        }
      });
    } else {
      bus.on(opts.throwingEvent, () => {
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error("listener exploded");
        }
      });
      bus.on("tick:complete", () => {
        tickEvents++;
      });
    }
    bus.on("engine:error", () => {
      engineErrors++;
    });

    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const fakeTimer = {} as ReturnType<typeof setInterval>;
    let intervalHandler: (() => void) | undefined;
    globalThis.setInterval = ((handler: Parameters<typeof setInterval>[0], ...args: unknown[]) => {
      if (typeof handler === "function") {
        const callback = handler as (...callbackArgs: unknown[]) => void;
        intervalHandler = () => callback(...args.slice(1));
      }
      return fakeTimer;
    }) as typeof setInterval;
    globalThis.clearInterval = ((timer: Parameters<typeof clearInterval>[0]) => {
      void timer;
    }) as typeof clearInterval;

    try {
      scheduler.start();
      if (!intervalHandler) {
        throw new Error("Expected scheduler.start() to install an interval handler.");
      }
      intervalHandler();
      intervalHandler();
      scheduler.stop();
    } finally {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
    }

    return { tickEvents, engineErrors };
  }

  test("start() catches listener exceptions and keeps ticking", () => {
    const { tickEvents, engineErrors } = assertListenerErrorRecovery({
      throwingEvent: "tick:complete",
      model: createPumpModel(),
    });
    expect(tickEvents).toBeGreaterThanOrEqual(2);
    expect(engineErrors).toBeGreaterThanOrEqual(1);
  });

  test("throwing fault listener emits engine:error and scheduler continues", () => {
    const { tickEvents, engineErrors } = assertListenerErrorRecovery({
      throwingEvent: "fault:triggered",
      model: ALWAYS_ON_FAULT_MODEL,
    });
    expect(tickEvents).toBeGreaterThanOrEqual(2);
    expect(engineErrors).toBeGreaterThanOrEqual(1);
  });

  test("fault listener exception on one asset does not skip remaining assets in tick", () => {
    const { scheduler, runtime, bus, graph } = createBareSchedulerStack();
    runtime.registerModel(ALWAYS_ON_FAULT_MODEL);
    runtime.spawn("pump", 2);

    scheduler.tick();

    let shouldThrow = true;
    let engineErrors = 0;
    bus.on("fault:triggered", () => {
      if (shouldThrow) {
        shouldThrow = false;
        throw new Error("fault listener exploded");
      }
    });
    bus.on("engine:error", () => {
      engineErrors++;
    });

    scheduler.tick();

    expect(engineErrors).toBeGreaterThanOrEqual(1);
    const node2 = graph.getNode("pump-002");
    expect(node2?.members.get("rpm")).toBeDefined();
  });

  test("tick ordering: lifecycle before faults before generators", () => {
    const order: string[] = [];

    class InstrumentedLifecycle extends LifecycleEngine {
      override advanceLifecycle(...args: Parameters<LifecycleEngine["advanceLifecycle"]>): void {
        order.push("lifecycle");
        super.advanceLifecycle(...args);
      }

      override applyLifecycleEffects(
        ...args: Parameters<LifecycleEngine["applyLifecycleEffects"]>
      ) {
        order.push("apply-effects");
        return super.applyLifecycleEffects(...args);
      }
    }

    class InstrumentedFaultEngine extends FaultEngine {
      override evaluateFaults(...args: Parameters<FaultEngine["evaluateFaults"]>): void {
        order.push("faults");
        super.evaluateFaults(...args);
      }
    }

    const bus = createEventBus();
    const graph = new AssetGraph();
    const rng = createSeededRNG(42);
    const lifecycle = new InstrumentedLifecycle();
    const faults = new InstrumentedFaultEngine();
    const runtime = new AssetRuntime(bus, graph, rng, lifecycle, faults);
    const scheduler = new Scheduler(
      { tickIntervalMs: 1000, timeMultiplier: 1 },
      runtime,
      graph,
      lifecycle,
      faults,
      bus,
    );

    runtime.registerModel(createPumpModel({ faults: [OVERSPEED_FAULT] }));
    runtime.spawn("pump", 1);
    order.length = 0;

    bus.on("tick:complete", () => order.push("tick:complete"));

    scheduler.tick();

    const lifecycleIdx = order.indexOf("lifecycle");
    const faultsIdx = order.indexOf("faults");
    const applyEffectsIdx = order.indexOf("apply-effects");
    const completeIdx = order.indexOf("tick:complete");

    expect(lifecycleIdx).toBeLessThan(faultsIdx);
    expect(faultsIdx).toBeLessThan(applyEffectsIdx);
    expect(faultsIdx).toBeLessThan(completeIdx);
  });

  test("constructor bootstraps existing assets so derived state is not stuck on defaults", () => {
    const { runtime, graph, lifecycle, faults, bus } = createCoreStack();
    runtime.registerModel(createBootstrapStatusModel());
    const [asset] = runtime.spawn("bootstrap-status", 1);

    expect(asset?.members.get("running")?.value).toBe(false);
    expect(asset?.members.get("health_state")?.value).toBe("faulted");
    expect(asset?.members.get("availability_state")?.value).toBe("stopped");

    const scheduler = new Scheduler(
      { tickIntervalMs: 1000, timeMultiplier: 1 },
      runtime,
      graph,
      lifecycle,
      faults,
      bus,
    );

    const node = graph.getNode("status-001");
    expect(node?.members.get("running")?.value).toBe(true);
    expect(node?.members.get("health_state")?.value).toBe("normal");
    expect(node?.members.get("availability_state")?.value).toBe("running");
    scheduler.stop();
  });

  test("spawned assets bootstrap immediately when scheduler already exists", () => {
    const { runtime, graph } = createBareSchedulerStack();
    runtime.registerModel(createBootstrapStatusModel());
    runtime.spawn("bootstrap-status", 1);

    const node = graph.getNode("status-001");
    expect(node?.members.get("running")?.value).toBe(true);
    expect(node?.members.get("health_state")?.value).toBe("normal");
    expect(node?.members.get("availability_state")?.value).toBe("running");
    expect(node?.previousMembers.size).toBe(0);
    expect(node?.previousProcessValues.size).toBe(0);
  });

  test("bootstrap respects stopped defaults while still clearing stale health defaults", () => {
    const { runtime, graph } = createBareSchedulerStack();
    runtime.registerModel(createBootstrapStatusModel(false));
    runtime.spawn("bootstrap-status", 1);

    const node = graph.getNode("status-001");
    expect(node?.members.get("running")?.value).toBe(false);
    expect(node?.members.get("health_state")?.value).toBe("normal");
    expect(node?.members.get("availability_state")?.value).toBe("stopped");
  });

  test("restored assets bootstrap immediately without seeding fault history", () => {
    const { runtime, graph, scheduler } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        faults: [
          {
            name: "always_on",
            trigger: { rate_per_hour: 1e9 },
            effects: { rpm: { multiplier: 1.1 } },
          },
        ],
      }),
    );

    const snapshot: PersistedAsset = {
      id: "pump-005",
      model: "pump",
      browsePath: ["area-a", "pump-005"],
      parameters: { rated_rpm: 1500 },
      lifecycleStage: "normal",
      operatingHours: 0,
      activeFaults: [],
      observationState: {},
      faultState: {},
    };

    runtime.restoreAsset(snapshot);

    const nodeAfterRestore = graph.getNode("pump-005");
    expect(nodeAfterRestore?.previousMembers.size).toBe(0);
    expect(nodeAfterRestore?.previousProcessValues.size).toBe(0);
    expect(nodeAfterRestore?.activeFaults.size).toBe(0);

    scheduler.tick();
    const nodeAfterFirstTick = graph.getNode("pump-005");
    expect(nodeAfterFirstTick?.activeFaults.size).toBe(0);

    scheduler.tick();
    const nodeAfterSecondTick = graph.getNode("pump-005");
    expect(nodeAfterSecondTick?.activeFaults.has("always_on")).toBe(true);
  });

  test("correlated member uses previous member value from same tick", () => {
    const { scheduler, graph } = createSchedulerStack();
    scheduler.tick();

    const node = graph.getNode("pump-001");
    const rpm = node?.members.get("rpm")?.value as number;
    const flow = node?.members.get("flow")?.value as number;

    expect(flow).toBeCloseTo(0.067 * rpm);
  });

  test("previous_member reads bootstrapped prior state on the first real tick", () => {
    const { runtime, graph, scheduler } = createBareSchedulerStack();
    runtime.registerModel({
      schema_version: "2",
      model: { name: "previous-member-test" },
      members: {
        pressure: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          default: 10,
          generator: {
            type: "step",
            values: [20, 30],
            interval: 1,
          },
        },
        delayed_pressure: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          default: 10,
          generator: {
            type: "weighted-sum",
            bias: 0,
            terms: [{ weight: 1, input: { previous_member: "pressure" } }],
            min: 0,
            max: 100,
          },
        },
      },
    });
    runtime.spawn("previous-member-test", 1);

    const nodeAfterBootstrap = graph.getNode("test-001");
    expect(nodeAfterBootstrap?.members.get("pressure")?.value).toBe(20);
    expect(nodeAfterBootstrap?.members.get("delayed_pressure")?.value).toBe(10);

    scheduler.tick();
    const nodeAfterFirstTick = graph.getNode("test-001");
    expect(nodeAfterFirstTick?.members.get("pressure")?.value).toBe(30);
    expect(nodeAfterFirstTick?.members.get("delayed_pressure")?.value).toBe(20);

    scheduler.tick();
    const nodeAfterSecondTick = graph.getNode("test-001");
    expect(nodeAfterSecondTick?.members.get("pressure")?.value).toBe(20);
    expect(nodeAfterSecondTick?.members.get("delayed_pressure")?.value).toBe(30);
  });

  test("bootstrap skips startup observation artifacts until the first real tick", () => {
    const { runtime, graph, scheduler } = createBareSchedulerStack();
    runtime.registerModel(createBootstrapObservationModel());
    const [asset] = runtime.spawn("bootstrap-observation", 1);
    expect(asset).toBeDefined();

    const nodeAfterBootstrap = graph.getNode(asset?.id ?? "");
    expect(nodeAfterBootstrap?.members.get("gap_sensor")?.value).toBe(42);
    expect(nodeAfterBootstrap?.members.get("gap_sensor")?.quality).toBe("good");
    expect(nodeAfterBootstrap?.members.get("outlier_sensor")?.value).toBe(50);
    expect(nodeAfterBootstrap?.members.get("outlier_sensor")?.quality).toBe("good");
    expect(nodeAfterBootstrap?.members.get("burst_sensor")?.value).toBe(60);
    expect(nodeAfterBootstrap?.members.get("burst_sensor")?.quality).toBe("good");

    scheduler.tick();

    const nodeAfterFirstTick = graph.getNode(asset?.id ?? "");
    expect(nodeAfterFirstTick?.members.get("gap_sensor")?.value).toBe(42);
    expect(nodeAfterFirstTick?.members.get("gap_sensor")?.quality).toBe("bad");
    expect(nodeAfterFirstTick?.members.get("outlier_sensor")?.quality).toBe("uncertain");
    expect(nodeAfterFirstTick?.members.get("burst_sensor")?.quality).toBe("uncertain");
  });

  test("all members in a tick observe the same parameter snapshot", () => {
    const { scheduler, runtime, bus, graph } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        parameters: {
          gain: { type: "float", default: 1 },
        },
        members: {
          broken: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "pu",
            generator: {
              type: "weighted-sum",
              bias: 0,
              terms: [{ weight: 1, input: { param: "nonexistent" } }],
              min: null,
              max: null,
            },
          },
          derived: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "pu",
            generator: {
              type: "weighted-sum",
              bias: 0,
              terms: [{ weight: 1, input: { param: "gain" } }],
              min: null,
              max: null,
            },
          },
        },
      }),
    );
    runtime.spawn("pump", 1);

    bus.on("engine:error", (evt) => {
      if (evt.context.includes('generator="broken"')) {
        runtime.setParameter("pump-001", "gain", 999);
      }
    });

    scheduler.tick();

    const node = graph.getNode("pump-001");
    expect(node?.members.get("derived")?.value).toBe(1);
    expect(runtime.getAsset("pump-001")?.parameters["gain"]).toBe(999);
  });

  test("in-tick member values do not leak across assets", () => {
    const { scheduler, runtime, bus, graph } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        parameters: {
          target: { type: "float", default: 42 },
        },
        members: {
          run_command: {
            kind: "variable",
            data_type: "Boolean",
            access: "readwrite",
          },
          load: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "pu",
            generator: {
              type: "gate",
              enabled_member: "run_command",
              disabled_value: 0,
              input: { param: "target" },
            },
          },
        },
      }),
    );
    runtime.spawn("pump", 2);
    runtime.setMemberValue("pump-001", "run_command", true);

    const errorContexts: string[] = [];
    bus.on("engine:error", (evt) => {
      errorContexts.push(evt.context);
    });

    scheduler.tick();

    expect(graph.getNode("pump-001")?.members.get("load")?.value).toBe(42);
    expect(graph.getNode("pump-002")?.members.get("load")).toBeUndefined();
    expect(
      errorContexts.some((context) => context === 'generator="load" asset="pump-002" tick=1'),
    ).toBe(true);
  });

  function createFaultTestStack(faultName: string, triggerProbability: number) {
    const stack = createBareSchedulerStack();
    stack.runtime.registerModel(
      createPumpModel({
        members: {
          rpm: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "rpm",
            generator: { type: "noise", center: 100, stddev: 0 },
          },
        },
        faults: [
          {
            name: faultName,
            trigger: { rate_per_hour: triggerProbability * 3600 },
            effects: { rpm: { multiplier: 2 } },
          },
        ],
      }),
    );
    stack.runtime.spawn("pump", 1);
    return stack;
  }

  test("faults are applied before generator values are written in the same tick", () => {
    const { scheduler, graph } = createFaultTestStack("instant", 1);

    scheduler.tick();
    scheduler.tick();

    const node = graph.getNode("pump-001");
    const rpm = node?.members.get("rpm");
    expect(rpm?.value).toBe(200);
    expect(rpm?.quality).toBe("good");
  });

  test("manual fault trigger and clear cycle updates member values", () => {
    const { scheduler, runtime, graph } = createFaultTestStack("cavitation", 0);

    scheduler.tick();
    let node = graph.getNode("pump-001");
    expect(node?.members.get("rpm")?.value).toBe(100);
    expect(node?.members.get("rpm")?.quality).toBe("good");

    runtime.triggerFault("pump-001", "cavitation");
    scheduler.tick();
    node = graph.getNode("pump-001");
    expect(node?.members.get("rpm")?.value).toBe(200);
    expect(node?.members.get("rpm")?.quality).toBe("good");

    runtime.clearFault("pump-001", "cavitation");
    scheduler.tick();
    node = graph.getNode("pump-001");
    expect(node?.members.get("rpm")?.value).toBe(100);
    expect(node?.members.get("rpm")?.quality).toBe("good");
  });

  test("removing asset during tick does not create ghost member writes", () => {
    const { scheduler, runtime, bus, graph } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        faults: [
          {
            name: "always_on",
            trigger: { rate_per_hour: 1e9 },
            effects: { rpm: { multiplier: 2, duration_s: 2 } },
          },
        ],
      }),
    );
    runtime.spawn("pump", 1);

    bus.on("fault:triggered", (evt) => {
      if (evt.assetId === "pump-001") {
        runtime.remove(evt.assetId);
      }
    });

    scheduler.tick();
    scheduler.tick();

    expect(runtime.getAsset("pump-001")).toBeUndefined();
    expect(graph.hasNode("pump-001")).toBe(false);
  });

  test("member timestamps use deterministic simulation time, not wall clock", () => {
    const { scheduler, graph } = createSchedulerStack();
    scheduler.tick();

    const node = graph.getNode("pump-001");
    const rpmValue = node?.members.get("rpm");
    expect(rpmValue?.timestamp).toBe(scheduler.getSimulationTime());
  });

  test("generator exception emits engine:error without halting tick loop", () => {
    const { scheduler, runtime, graph, bus } = createBareSchedulerStack();
    runtime.registerModel(ORPHAN_PARAM_MODEL);
    runtime.spawn("pump", 1);

    const errors: string[] = [];
    bus.on("engine:error", (evt) => errors.push(evt.context));

    scheduler.tick();

    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors[0]).toContain("orphan");
    expectNodeHasRpmValue(graph, "pump-001");
  });

  test("member override writes during tick apply on the next tick snapshot", () => {
    const { scheduler, runtime, graph, bus } = createBareSchedulerStack();
    runtime.registerModel({
      schema_version: "2",
      model: { name: "override-snapshot" },
      members: {
        broken: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "weighted-sum",
            bias: 0,
            terms: [{ weight: 1, input: { param: "missing" } }],
            min: null,
            max: null,
          },
        },
        command_target: {
          kind: "variable",
          data_type: "Double",
          access: "readwrite",
          default: 0,
          generator: { type: "step", values: [1], interval: 60 },
        },
      },
    } satisfies AssetModel);
    runtime.spawn("override-snapshot", 1);

    bus.on("engine:error", () => {
      runtime.setMemberValue("snapshot-001", "command_target", 99);
    });

    scheduler.tick();
    expect(graph.getNode("snapshot-001")?.members.get("command_target")?.value).toBe(1);

    scheduler.tick();
    expect(graph.getNode("snapshot-001")?.members.get("command_target")?.value).toBe(99);
  });

  test("persistently-throwing generator quarantines asset after 5 consecutive errors", () => {
    const { scheduler, runtime, graph, bus } = createBareSchedulerStack();
    runtime.registerModel(RUNTIME_ERRORING_MODEL);
    runtime.spawn("pump", 1);

    const errorContexts: string[] = [];
    bus.on("engine:error", (evt) => errorContexts.push(evt.context));

    for (let i = 0; i < 4; i++) scheduler.tick();
    expect(scheduler.isQuarantined("pump-001")).toBe(false);
    expect(errorContexts.filter((c) => c.includes("generator"))).toHaveLength(4);

    scheduler.tick();
    expect(scheduler.isQuarantined("pump-001")).toBe(true);
    expect(errorContexts.some((c) => c.includes("circuit-breaker"))).toBe(true);

    const node = graph.getNode("pump-001");
    expect(node?.members.get("flow")).toBeUndefined();

    expect(node?.members.get("rpm")).toBeDefined();

    const errorCountAtQuarantine = errorContexts.length;
    scheduler.tick();
    expect(errorContexts.length).toBe(errorCountAtQuarantine);
  });

  test("unquarantineAsset lifts the quarantine and restarts the 5-error count", () => {
    const { scheduler, runtime } = createBareSchedulerStack();
    runtime.registerModel(RUNTIME_ERRORING_MODEL);
    runtime.spawn("pump", 1);

    for (let i = 0; i < 4; i++) scheduler.tick();
    expect(scheduler.isQuarantined("pump-001")).toBe(false);

    scheduler.unquarantineAsset("pump-001");

    for (let i = 0; i < 4; i++) scheduler.tick();
    expect(scheduler.isQuarantined("pump-001")).toBe(false);

    scheduler.tick();
    expect(scheduler.isQuarantined("pump-001")).toBe(true);
  });

  test("setTimeMultiplier accepts 1000 (boundary) and rejects > 1000", () => {
    const { scheduler } = createSchedulerStack();

    scheduler.setTimeMultiplier(1000);
    expect(scheduler.getTimeMultiplier()).toBe(1000);

    expect(() => scheduler.setTimeMultiplier(1001)).toThrow(MiravoError);

    expect(scheduler.getTimeMultiplier()).toBe(1000);
  });

  test("NaN from generator skips member write and emits engine:error", () => {
    const { scheduler, runtime, graph, bus } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        members: {
          rpm: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "rpm",
            generator: { type: "noise", center: 1500, stddev: 10 },
          },
        },
        lifecycle: {
          stages: [
            {
              name: "new",
              duration_hours: [1, 1],
              effects: { rpm: { multiplier: Number.POSITIVE_INFINITY } },
            },
          ],
        },
      }),
    );
    runtime.spawn("pump", 1);

    const errors: string[] = [];
    bus.on("engine:error", (evt) => errors.push(evt.error.message));

    scheduler.tick();

    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("rpm");
    expect(errors[0]).toContain("Infinity");
    expect(graph.getNode("pump-001")?.members.get("rpm")).toBeUndefined();
  });
});

describe("Scheduler delta pipeline", () => {
  test("first tick emits delta for all members (initial write)", () => {
    const { scheduler, bus } = createSchedulerStack();
    const deltas: AssetGraphDelta[] = [];
    bus.on("tick:complete", (evt) => deltas.push(evt.delta));

    scheduler.tick();

    const d = deltas[0];
    expect(d).toBeDefined();
    if (!d) {
      throw new Error("Expected first delta to be defined.");
    }
    const memberNames = d.memberChanged.map((m) => m.memberName);
    expect(memberNames).toContain("rpm");
    expect(memberNames).toContain("flow");
    for (const mc of d.memberChanged) {
      expect(mc.assetId).toBe("pump-001");
      expect(mc.quality).toBe("good");
    }
  });

  test("timestamp-only refresh emits no delta when value and quality are unchanged", () => {
    const { scheduler, runtime, bus } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        members: {
          rpm: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "rpm",
            generator: { type: "step", values: [100], interval: 60 },
          },
        },
      }),
    );
    runtime.spawn("pump", 1);

    const deltas: AssetGraphDelta[] = [];
    bus.on("tick:complete", (evt) => deltas.push(evt.delta));

    scheduler.tick();
    expect(deltas[0]?.memberChanged.length).toBe(1);
    expect(deltas[0]?.memberChanged[0]?.value).toBe(100);

    scheduler.tick();
    expect(deltas[1]?.memberChanged.length).toBe(0);
  });

  test("binding-backed writes flow through delta", () => {
    const { scheduler, runtime, bus } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        members: {
          running: {
            kind: "variable",
            data_type: "Boolean",
            access: "read",
            binding: { type: "fault-active" },
          },
        },
      }),
    );
    runtime.spawn("pump", 1);

    const deltas: AssetGraphDelta[] = [];
    bus.on("tick:complete", (evt) => deltas.push(evt.delta));

    scheduler.tick();

    const bindingChanges = (deltas[0]?.memberChanged ?? []).filter(
      (m) => m.memberName === "running",
    );
    expect(bindingChanges.length).toBe(1);
    expect(bindingChanges[0]?.value).toBe(false);
  });

  describe.each(OUT_OF_BAND_SPEEDS)(
    "binding members after an out-of-band fault change (%dx time)",
    (speed) => {
      const bindingModel = createPumpModel({
        members: {
          fault_active: {
            kind: "variable",
            data_type: "Boolean",
            access: "read",
            binding: { type: "fault-active" },
          },
          active_fault_code: {
            kind: "variable",
            data_type: "String",
            access: "read",
            binding: { type: "active-fault-code", fallback: "none" },
          },
          fault_count: {
            kind: "variable",
            data_type: "UInt32",
            access: "read",
            binding: { type: "fault-count" },
          },
        },
        faults: [
          { name: "valve_stuck", trigger: { rate_per_hour: 0 }, effects: { fault_count: {} } },
        ],
      });

      test("deltas carry the injected fault within one tick and clear it once", () => {
        const { scheduler, runtime, bus } = createBareSchedulerStack(speed);
        runtime.registerModel(bindingModel);
        runtime.spawn("pump", 1);
        const seen = new Map<string, unknown>();
        const perTick: string[][] = [];
        bus.on("tick:complete", (evt) => {
          perTick.push(evt.delta.memberChanged.map((m) => m.memberName));
          for (const m of evt.delta.memberChanged) seen.set(m.memberName, m.value);
        });
        const adapterView = () => [
          seen.get("fault_active"),
          seen.get("active_fault_code"),
          seen.get("fault_count"),
        ];
        scheduler.tick();
        scheduler.tick();
        expect(adapterView()).toEqual([false, "none", 0]);

        runtime.triggerFault("pump-001", "valve_stuck");
        scheduler.reconcileAsset("pump-001");
        scheduler.tick();
        expect(adapterView()).toEqual([true, "valve_stuck", 1]);
        scheduler.tick();
        scheduler.tick();
        expect(adapterView()).toEqual([true, "valve_stuck", 1]);

        runtime.clearFault("pump-001", "valve_stuck");
        scheduler.reconcileAsset("pump-001");
        scheduler.tick();
        expect(adapterView()).toEqual([false, "none", 0]);
        const published = perTick.flat().filter((name) => name === "fault_active");
        expect(published).toHaveLength(3);
      });
    },
  );

  test("passive variable override writes flow through delta", () => {
    const { scheduler, runtime, bus } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        members: {
          setpoint: {
            kind: "variable",
            data_type: "Double",
            access: "readwrite",
            unit: "rpm",
          },
          rpm: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "rpm",
            generator: { type: "noise", center: 1500, stddev: 10 },
          },
        },
      }),
    );
    runtime.spawn("pump", 1);

    runtime.setMemberValue("pump-001", "setpoint", 1200);

    const deltas: AssetGraphDelta[] = [];
    bus.on("tick:complete", (evt) => deltas.push(evt.delta));

    scheduler.tick();

    runtime.setMemberValue("pump-001", "setpoint", 1500);

    scheduler.tick();

    const setpointChanges = (deltas[1]?.memberChanged ?? []).filter(
      (m) => m.memberName === "setpoint",
    );
    expect(setpointChanges.length).toBe(1);
    expect(setpointChanges[0]?.value).toBe(1500);
  });

  test("delta contains entries from multiple assets", () => {
    const { scheduler, runtime, bus } = createBareSchedulerStack();
    runtime.registerModel(
      createPumpModel({
        members: {
          rpm: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "rpm",
            generator: { type: "noise", center: 1500, stddev: 10 },
          },
        },
      }),
    );
    runtime.spawn("pump", 3);

    const deltas: AssetGraphDelta[] = [];
    bus.on("tick:complete", (evt) => deltas.push(evt.delta));

    scheduler.tick();

    const assetIds = new Set((deltas[0]?.memberChanged ?? []).map((m) => m.assetId));
    expect(assetIds.size).toBe(3);
  });

  test("an unchanged member keeps its original timestamp and publishes no delta", () => {
    const { runtime, graph, lifecycle, faults, bus } = createCoreStack();
    const model = createPumpModel({
      members: {
        rpm: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "rpm",
          generator: { type: "step", values: [100], interval: 1000 },
        },
      },
    });
    runtime.registerModel(model);
    runtime.spawn("pump", 1);
    const scheduler = new Scheduler(
      { tickIntervalMs: 1000, timeMultiplier: 1 },
      runtime,
      graph,
      lifecycle,
      faults,
      bus,
    );

    scheduler.tick();
    const node = graph.getNode("pump-001");
    expect(node).toBeDefined();
    const firstMV = node?.members.get("rpm");
    expect(firstMV).toBeDefined();
    expect(firstMV?.value).toBe(100);
    const firstTimestamp = firstMV?.timestamp;

    let delta2: AssetGraphDelta | undefined;
    bus.on("tick:complete", (evt) => {
      delta2 = evt.delta;
    });

    scheduler.tick();
    const secondMV = node?.members.get("rpm");
    expect(secondMV?.value).toBe(100);
    expect(secondMV?.timestamp).toBe(firstTimestamp);
    const rpmDelta = delta2?.memberChanged.filter((mc) => mc.memberName === "rpm");
    expect(rpmDelta).toHaveLength(0);
  });

  test("overrunThresholdMultiplier rejects values outside [1, 10]", () => {
    const { runtime, graph, lifecycle, faults, bus } = createCoreStack();

    const invalid = [
      0,
      0.9,
      11,
      100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const multiplier of invalid) {
      expect(
        () =>
          new Scheduler(
            { tickIntervalMs: 1000, timeMultiplier: 1, overrunThresholdMultiplier: multiplier },
            runtime,
            graph,
            lifecycle,
            faults,
            bus,
          ),
      ).toThrow(MiravoError);
    }
  });

  test("descending chirp (start_freq_hz > Nyquist) throws MiravoError", () => {
    const { runtime, graph, lifecycle, faults, bus } = createCoreStack();

    // 10ms tick → Nyquist = 50Hz. start_freq_hz=100 violates it; end_freq_hz=5 does not.
    const scheduler = new Scheduler(
      { tickIntervalMs: 10, timeMultiplier: 1 },
      runtime,
      graph,
      lifecycle,
      faults,
      bus,
    );

    runtime.registerModel({
      schema_version: "2",
      model: { name: "descending-chirp" },
      members: {
        tag: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "Hz",
          generator: {
            type: "chirp",
            center: 0,
            amplitude: 1,
            start_freq_hz: 100,
            end_freq_hz: 5,
            sweep_duration: 10,
            sweep: "linear",
            repeat: true,
          },
        },
      },
    });
    runtime.spawn("descending-chirp", 1);

    expect(() => scheduler.start()).toThrow(MiravoError);
    scheduler.stop();
  });

  test("overrunThresholdMultiplier accepts boundary values 1 and 10", () => {
    const { runtime, graph, lifecycle, faults, bus } = createCoreStack();

    expect(
      () =>
        new Scheduler(
          { tickIntervalMs: 1000, timeMultiplier: 1, overrunThresholdMultiplier: 1 },
          runtime,
          graph,
          lifecycle,
          faults,
          bus,
        ),
    ).not.toThrow();

    expect(
      () =>
        new Scheduler(
          { tickIntervalMs: 1000, timeMultiplier: 1, overrunThresholdMultiplier: 10 },
          runtime,
          graph,
          lifecycle,
          faults,
          bus,
        ),
    ).not.toThrow();
  });
});
