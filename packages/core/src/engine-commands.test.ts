import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type {
  AdapterMetrics,
  EngineCommand,
  ProtocolAdapter,
  ProtocolConfig,
} from "@miravo/shared";
import { createEngine } from "./engine.ts";
import {
  createPumpModel,
  createTestTemplateLoader,
  RUNTIME_ERRORING_MODEL,
  type TestTemplateFile,
} from "./test-fixtures.ts";
import { createTmpFileUtils } from "./test-tmp-utils.ts";

const { writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-engine-commands"),
);

afterEach(async () => {
  await cleanupTmpDir();
});

function createTestEngine() {
  const engine = createEngine({
    factoryName: "test-sim",
    seed: 42,
    tickIntervalMs: 1000,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel(
    createPumpModel({
      faults: [
        {
          name: "cavitation",
          trigger: { rate_per_hour: 0 },
          effects: { rpm: { multiplier: 0.5 } },
        },
      ],
    }),
  );
  engine.runtime.spawn("pump", 2);
  return engine;
}

function createBareEngine() {
  return createEngine({
    factoryName: "test-sim",
    seed: 42,
    tickIntervalMs: 1000,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
}

function createNoopAdapter(name: string): ProtocolAdapter {
  const metrics: AdapterMetrics = {
    connected: true,
    messagesPublished: 0,
    messagesAttempted: 0,
    messagesFiltered: 0,
    errorsCount: 0,
    lastPublishMs: 0,
  };

  return {
    name,
    async start(_config: ProtocolConfig): Promise<void> {},
    async stop(): Promise<void> {},
    async onTick(): Promise<void> {},
    getMetrics: () => metrics,
  };
}

function createMethodEngine() {
  const engine = createBareEngine();
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "pump" },
    parameters: {
      target_rpm: { type: "float", default: 1500, unit: "rpm" },
      retry_limit: { type: "int", default: 3, min: 0, max: 5 },
    },
    methods: {
      Stop: {
        runtime: {
          type: "set-members",
          writes: [{ member: "run_command", value: false }],
        },
        output_arguments: {
          accepted: { data_type: "Boolean" },
        },
      },
      Start: {
        runtime: {
          type: "set-members",
          writes: [{ member: "run_command", value: true }],
        },
        output_arguments: {
          accepted: { data_type: "Boolean" },
        },
      },
      SetSpeed: {
        input_arguments: {
          speed_rpm: { data_type: "Double", unit: "rpm" },
        },
        runtime: {
          type: "set-members",
          writes: [{ member: "speed_setpoint", argument: "speed_rpm" }],
        },
        output_arguments: {
          accepted: { data_type: "Boolean" },
        },
      },
      TuneDefault: {
        input_arguments: {
          speed_rpm: { data_type: "Double", unit: "rpm" },
        },
        runtime: {
          type: "set-parameters",
          writes: [{ parameter: "target_rpm", argument: "speed_rpm" }],
        },
        output_arguments: {
          accepted: { data_type: "Boolean" },
        },
      },
      TuneBatchUnsafe: {
        input_arguments: {
          speed_rpm: { data_type: "Double", unit: "rpm" },
          retry_limit_value: { data_type: "Double" },
        },
        runtime: {
          type: "set-parameters",
          writes: [
            { parameter: "target_rpm", argument: "speed_rpm" },
            { parameter: "retry_limit", argument: "retry_limit_value" },
          ],
        },
        output_arguments: {
          accepted: { data_type: "Boolean" },
        },
      },
      ResetFault: {
        runtime: { type: "clear-faults" },
        output_arguments: {
          accepted: { data_type: "Boolean" },
        },
      },
    },
    members: {
      run_command: {
        kind: "variable",
        data_type: "Boolean",
        access: "readwrite",
        default: true,
      },
      speed_setpoint: {
        kind: "variable",
        data_type: "Double",
        access: "readwrite",
        unit: "rpm",
        default: 1500,
      },
      mode_command: {
        kind: "variable",
        data_type: "String",
        access: "readwrite",
        enum_values: ["auto", "manual"],
        default: "auto",
      },
      rpm: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "rpm",
        generator: {
          type: "gate",
          enabled_member: "run_command",
          disabled_value: 0,
          input: { member: "speed_setpoint" },
        },
      },
    },
    faults: [
      {
        name: "cavitation",
        trigger: { rate_per_hour: 0 },
        effects: { rpm: { multiplier: 0.5 } },
      },
    ],
  });
  engine.runtime.spawn("pump", 1);
  return engine;
}

describe("engine.execute() — spawn", () => {
  test("spawns assets from a registered model", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());

    const result = await engine.execute({ type: "spawn", model: "pump", count: 3 });

    expect(result.success).toBe(true);
    expect(result.command).toBe("spawn");
    expect(result.data).toEqual(["pump-001", "pump-002", "pump-003"]);
    expect(engine.runtime.getAssetCount()).toBe(3);
  });

  test("dryRun returns the IDs a spawn would create without mutating", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());
    await engine.execute({ type: "spawn", model: "pump", count: 2 });

    const preview = await engine.execute({ type: "spawn", model: "pump", count: 3, dryRun: true });
    expect(preview.success).toBe(true);
    expect(preview.data).toEqual(["pump-003", "pump-004", "pump-005"]);
    expect(engine.runtime.getAssetCount()).toBe(2);

    const real = await engine.execute({ type: "spawn", model: "pump", count: 3 });
    expect(real.data).toEqual(["pump-003", "pump-004", "pump-005"]);
  });

  test("dryRun does not reserve the auto prefix or touch counters", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());

    await engine.execute({ type: "spawn", model: "pump", count: 1, dryRun: true });
    const custom = await engine.execute({
      type: "spawn",
      model: "pump",
      count: 1,
      assetPrefix: "tank",
      dryRun: true,
    });
    expect(custom.data).toEqual(["tank-001"]);
    expect(engine.runtime.getAssetCount()).toBe(0);
    const first = await engine.execute({ type: "spawn", model: "pump", count: 1 });
    expect(first.data).toEqual(["pump-001"]);
  });

  test("dryRun reports an exact assetName collision and bad count combos", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());
    await engine.execute({ type: "spawn", model: "pump", count: 1, assetName: "boiler" });

    const taken = await engine.execute({
      type: "spawn",
      model: "pump",
      count: 1,
      assetName: "boiler",
      dryRun: true,
    });
    expect(taken.success).toBe(false);
    expect(taken.error).toContain("already exists");

    const many = await engine.execute({
      type: "spawn",
      model: "pump",
      count: 2,
      assetName: "other",
      dryRun: true,
    });
    expect(many.success).toBe(false);
    expect(many.error).toContain("count 1");
  });

  test("dryRun validates protocol selection without starting the adapter", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());
    const command = {
      type: "spawn",
      model: "pump",
      count: 1,
      protocolScope: ["mqtt"],
      dryRun: true,
    } satisfies EngineCommand;
    const missing = await engine.execute(command);
    expect(missing.success).toBe(false);
    expect(missing.error).toContain('Adapter "mqtt" is not registered');

    let starts = 0;
    engine.registerAvailableAdapter(
      "mqtt",
      async () => {
        starts++;
        return { adapter: createNoopAdapter("mqtt"), endpoint: "test://mqtt" };
      },
      {},
    );
    const preview = await engine.execute(command);
    expect(preview.success).toBe(true);
    expect(preview.data).toEqual(["pump-001"]);
    expect(starts).toBe(0);
    expect(engine.runtime.getAssetCount()).toBe(0);
    expect(engine.getAvailableAdapters()[0]?.enabled).toBe(false);
  });

  test("fails when model is not registered", async () => {
    const result = await createBareEngine().execute({
      type: "spawn",
      model: "nonexistent",
      count: 1,
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("nonexistent");
  });

  test("auto-registers a model via ensureModelRegistered on spawn", async () => {
    let runtime: ReturnType<typeof createEngine>["runtime"] | null = null;
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: {
        enabled: false,
        ensureModelRegistered: (modelName) => {
          if (modelName === "pump") runtime?.registerModel(createPumpModel());
        },
      },
    });
    runtime = engine.runtime;

    const result = await engine.execute({ type: "spawn", model: "pump", count: 1 });

    expect(result.success).toBe(true);
    expect(engine.runtime.getAssetCount()).toBe(1);
  });

  test("still fails when ensureModelRegistered cannot resolve the model", async () => {
    let calls = 0;
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: {
        enabled: false,
        ensureModelRegistered: () => {
          calls++;
          throw new Error("model file not found");
        },
      },
    });

    const result = await engine.execute({ type: "spawn", model: "missing", count: 1 });

    expect(result.success).toBe(false);
    expect(result.message).toContain("missing");
    expect(calls).toBe(1);
  });

  test("passes explicit asset naming through", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());

    const result = await engine.execute({
      type: "spawn",
      model: "pump",
      count: 1,
      assetName: "line-a-pump-009",
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual(["line-a-pump-009"]);
    expect(engine.runtime.getAsset("line-a-pump-009")).toBeDefined();
  });

  test("auto-enables selected protocols before spawning", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());
    let starts = 0;
    engine.registerAvailableAdapter(
      "mqtt",
      async () => {
        starts++;
        return { adapter: createNoopAdapter("mqtt"), endpoint: "test://mqtt" };
      },
      {},
    );

    const result = await engine.execute({
      type: "spawn",
      model: "pump",
      count: 1,
      protocolScope: ["mqtt"],
    });

    expect(result.success).toBe(true);
    expect(starts).toBe(1);
    expect(engine.getAvailableAdapters()[0]?.enabled).toBe(true);
    expect(engine.runtime.getAsset("pump-001")?.protocolScope).toEqual(["mqtt"]);
  });

  test("aborts spawn when selected protocol cannot be enabled", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());
    engine.registerAvailableAdapter(
      "mqtt",
      async () => {
        throw new Error("port busy");
      },
      {},
    );

    const result = await engine.execute({
      type: "spawn",
      model: "pump",
      count: 1,
      protocolScope: ["mqtt"],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Could not enable selected protocol "mqtt"');
    expect(engine.runtime.getAssetCount()).toBe(0);
  });
});

describe("engine.execute() — removeAsset", () => {
  test("removes an existing asset", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({ type: "removeAsset", assetId: "pump-001" });

    expect(result.success).toBe(true);
    expect(engine.runtime.hasAsset("pump-001")).toBe(false);
  });

  test("fails for nonexistent asset", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({ type: "removeAsset", assetId: "pump-999" });

    expect(result.success).toBe(false);
    expect(result.message).toContain("pump-999");
  });
});

describe("engine.execute() — setParameter", () => {
  test("sets a parameter on a running asset", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({
      type: "setParameter",
      assetId: "pump-001",
      parameter: "rated_rpm",
      value: 2000,
    });

    expect(result.success).toBe(true);
    expect(engine.runtime.getAsset("pump-001")?.parameters["rated_rpm"]).toBe(2000);
  });

  test("fails for nonexistent asset", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({
      type: "setParameter",
      assetId: "pump-999",
      parameter: "rated_rpm",
      value: 2000,
    });

    expect(result.success).toBe(false);
  });

  test("fails for undefined parameter", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({
      type: "setParameter",
      assetId: "pump-001",
      parameter: "nonexistent_param",
      value: 42,
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("nonexistent_param");
  });

  test("fails for non-numeric parameter definition", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(
      createPumpModel({
        parameters: {
          rated_rpm: { type: "float", default: 1500, unit: "rpm" },
          control_mode: { type: "string", default: "auto" },
        },
      }),
    );
    engine.runtime.spawn("pump", 1);

    const result = await engine.execute({
      type: "setParameter",
      assetId: "pump-001",
      parameter: "control_mode",
      value: 1,
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("control_mode");
    expect(result.error).toContain("float/int");
  });

  test("fails when int parameter is set to a non-integer value", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel(
      createPumpModel({
        parameters: {
          rated_rpm: { type: "float", default: 1500, unit: "rpm" },
          poles: { type: "int", default: 4, unit: "count" },
        },
      }),
    );
    engine.runtime.spawn("pump", 1);

    const result = await engine.execute({
      type: "setParameter",
      assetId: "pump-001",
      parameter: "poles",
      value: 3.5,
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("poles");
    expect(result.error).toContain("safe whole numbers");
  });
});

describe("engine.execute() — triggerFault / clearFault", () => {
  test("triggers a fault on an asset", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({
      type: "triggerFault",
      assetId: "pump-001",
      fault: "cavitation",
    });

    expect(result.success).toBe(true);
    expect(engine.runtime.getAsset("pump-001")?.activeFaults.has("cavitation")).toBe(true);
  });

  test("reports the fault duration and time multiplier of a triggered fault", async () => {
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 10,
      persistence: { enabled: false },
    });
    engine.runtime.registerModel(
      createPumpModel({
        faults: [
          {
            name: "cavitation",
            trigger: { rate_per_hour: 0 },
            effects: { rpm: { multiplier: 0.5, duration_s: 180 } },
          },
        ],
      }),
    );
    engine.runtime.spawn("pump", 1);

    const result = await engine.execute({
      type: "triggerFault",
      assetId: "pump-001",
      fault: "cavitation",
    });

    expect(result.data).toEqual({ fault: "cavitation", durationSeconds: 180, timeMultiplier: 10 });
  });

  test("a second immediate trigger of an active fault says it changed nothing", async () => {
    const engine = createTestEngine();
    const trigger = { type: "triggerFault", assetId: "pump-001", fault: "cavitation" } as const;

    const first = await engine.execute(trigger);
    const second = await engine.execute(trigger);

    expect(first.message).toBe('Triggered fault "cavitation" on asset "pump-001".');
    expect(second.success).toBe(true);
    expect(second.message).toBe(
      'Fault "cavitation" on asset "pump-001" is already active; unchanged.',
    );
  });

  test("fails for nonexistent fault", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({
      type: "triggerFault",
      assetId: "pump-001",
      fault: "nonexistent",
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("nonexistent");
  });

  test("clears an active fault", async () => {
    const engine = createTestEngine();
    await engine.execute({ type: "triggerFault", assetId: "pump-001", fault: "cavitation" });

    const result = await engine.execute({
      type: "clearFault",
      assetId: "pump-001",
      fault: "cavitation",
    });

    expect(result.success).toBe(true);
    expect(engine.runtime.getAsset("pump-001")?.activeFaults.has("cavitation")).toBe(false);
  });

  test("fails to clear a fault that is not active", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({
      type: "clearFault",
      assetId: "pump-001",
      fault: "cavitation",
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      'Fault "cavitation" is not active on asset "pump-001" (it may have already ended).',
    );
    expect(result.data).toEqual({ reason: "not_active" });
  });
});

describe("engine.execute() — invokeMethod", () => {
  test("start/stop methods return outputs and immediately reconcile derived members", async () => {
    const engine = createMethodEngine();

    const result = await engine.execute({
      type: "invokeMethod",
      assetId: "pump-001",
      method: "Stop",
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ outputs: { accepted: true } });
    expect(engine.runtime.getAsset("pump-001")?.members.get("run_command")?.value).toBe(false);
    expect(engine.runtime.getAsset("pump-001")?.members.get("rpm")?.value).toBe(0);

    const restarted = await engine.execute({
      type: "invokeMethod",
      assetId: "pump-001",
      method: "Start",
    });
    expect(restarted.success).toBe(true);
    expect(restarted.data).toEqual({ outputs: { accepted: true } });
    expect(engine.runtime.getAsset("pump-001")?.members.get("run_command")?.value).toBe(true);
    expect(engine.runtime.getAsset("pump-001")?.members.get("rpm")?.value).toBe(1500);
  });

  test("invokes set-parameters methods", async () => {
    const engine = createMethodEngine();

    const result = await engine.execute({
      type: "invokeMethod",
      assetId: "pump-001",
      method: "TuneDefault",
      arguments: { speed_rpm: 1800 },
    });

    expect(result.success).toBe(true);
    expect(engine.runtime.getAsset("pump-001")?.parameters["target_rpm"]).toBe(1800);
  });

  test("invokes clear-faults methods", async () => {
    const engine = createMethodEngine();
    await engine.execute({ type: "triggerFault", assetId: "pump-001", fault: "cavitation" });

    const result = await engine.execute({
      type: "invokeMethod",
      assetId: "pump-001",
      method: "ResetFault",
    });

    expect(result.success).toBe(true);
    expect(engine.runtime.getAsset("pump-001")?.activeFaults.size).toBe(0);
  });

  test("returns accepted=false when method validation fails", async () => {
    const engine = createMethodEngine();

    const result = await engine.execute({
      type: "invokeMethod",
      assetId: "pump-001",
      method: "SetSpeed",
    });

    expect(result.success).toBe(false);
    expect(result.data).toEqual({ outputs: { accepted: false } });
  });

  test("does not partially apply set-members writes when a later write is rejected", async () => {
    const engine = createMethodEngine();
    engine.runtime.registerModel({
      schema_version: "2",
      model: { name: "pump-partial-members" },
      methods: {
        StopWithMode: {
          input_arguments: {
            mode: { data_type: "String" },
          },
          runtime: {
            type: "set-members",
            writes: [
              { member: "run_command", value: false },
              { member: "mode_command", argument: "mode" },
            ],
          },
          output_arguments: {
            accepted: { data_type: "Boolean" },
          },
        },
      },
      members: {
        run_command: {
          kind: "variable",
          data_type: "Boolean",
          access: "readwrite",
          default: true,
        },
        mode_command: {
          kind: "variable",
          data_type: "String",
          access: "readwrite",
          enum_values: ["auto", "manual"],
          default: "auto",
        },
      },
    });
    engine.runtime.spawn("pump-partial-members", 1);

    const result = await engine.execute({
      type: "invokeMethod",
      assetId: "members-001",
      method: "StopWithMode",
      arguments: { mode: "invalid" },
    });

    expect(result.success).toBe(false);
    expect(result.data).toEqual({ outputs: { accepted: false } });
    expect(engine.runtime.getAsset("members-001")?.members.get("run_command")?.value).toBe(true);
    expect(engine.runtime.getAsset("members-001")?.members.get("mode_command")?.value).toBe("auto");
  });

  test("rejects a set-members argument outside the member eu_range with an actionable error", async () => {
    const engine = createBareEngine();
    engine.runtime.registerModel({
      schema_version: "2",
      model: { name: "ranged" },
      methods: {
        SetSpeed: {
          input_arguments: { speed: { data_type: "Double" } },
          runtime: {
            type: "set-members",
            writes: [{ member: "speed_setpoint", argument: "speed" }],
          },
          output_arguments: { accepted: { data_type: "Boolean" } },
        },
      },
      members: {
        speed_setpoint: {
          kind: "variable",
          data_type: "Double",
          access: "readwrite",
          eu_range: [0, 10],
          default: 5,
        },
      },
    });
    engine.runtime.spawn("ranged", 1);

    const rejected = await engine.execute({
      type: "invokeMethod",
      assetId: "ranged-001",
      method: "SetSpeed",
      arguments: { speed: 1000 },
    });

    expect(rejected.success).toBe(false);
    expect(rejected.message).toContain("outside eu_range [0, 10]");
    expect(rejected.error).toBe("Write a value between 0 and 10.");
    expect(rejected.data).toEqual({ outputs: { accepted: false } });
    expect(engine.runtime.getAsset("ranged-001")?.members.get("speed_setpoint")?.value).toBe(5);

    const accepted = await engine.execute({
      type: "invokeMethod",
      assetId: "ranged-001",
      method: "SetSpeed",
      arguments: { speed: 10 },
    });
    expect(accepted.success).toBe(true);
    expect(engine.runtime.getAsset("ranged-001")?.members.get("speed_setpoint")?.value).toBe(10);
  });

  test.each([
    { value: 1.5, fix: "safe whole numbers" },
    { value: 6, fix: "between 0 and 5" },
  ])(
    "reports the actual parameter rejection ($value) without partial method writes or engine errors",
    async ({ value, fix }) => {
      const engine = createMethodEngine();

      const result = await engine.execute({
        type: "invokeMethod",
        assetId: "pump-001",
        method: "TuneBatchUnsafe",
        arguments: { speed_rpm: 1800, retry_limit_value: value },
      });

      expect(result.success).toBe(false);
      expect(result.data).toEqual({ outputs: { accepted: false } });
      expect(engine.runtime.getAsset("pump-001")?.parameters["target_rpm"]).toBe(1500);
      expect(engine.runtime.getAsset("pump-001")?.parameters["retry_limit"]).toBe(3);
      expect(result.message).toContain("retry_limit");
      expect(result.error).toContain(fix);
      expect(engine.getMetrics().core.engineErrorsCount).toBe(0);
    },
  );
});

describe("engine.execute() — pause / resume", () => {
  test("pauses a running engine", async () => {
    const engine = createTestEngine();
    await engine.start();

    const result = await engine.execute({ type: "pause" });

    expect(result.success).toBe(true);
    expect(engine.getMetrics().core.state).toBe("paused");
    expect(engine.scheduler.isPaused()).toBe(true);

    void engine.stop();
  });

  test("resumes a paused engine", async () => {
    const engine = createTestEngine();
    await engine.start();
    await engine.execute({ type: "pause" });

    const result = await engine.execute({ type: "resume" });

    expect(result.success).toBe(true);
    expect(engine.getMetrics().core.state).toBe("running");
    expect(engine.scheduler.isPaused()).toBe(false);

    void engine.stop();
  });

  test("fails to pause when not running", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({ type: "pause" });

    expect(result.success).toBe(false);
    expect(result.error).toContain("running");
  });

  test("fails to resume when not paused", async () => {
    const engine = createTestEngine();
    await engine.start();

    const result = await engine.execute({ type: "resume" });

    expect(result.success).toBe(false);
    expect(result.error).toContain("paused");

    void engine.stop();
  });
});

describe("engine.execute() — setSpeed", () => {
  test("changes the time multiplier", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({ type: "setSpeed", multiplier: 10 });

    expect(result.success).toBe(true);
    expect(engine.scheduler.getTimeMultiplier()).toBe(10);
  });

  test("fails for invalid multiplier", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({ type: "setSpeed", multiplier: -1 });

    expect(result.success).toBe(false);
  });
});

describe("engine.execute() — unquarantine", () => {
  test("unquarantines a quarantined asset", async () => {
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });
    engine.runtime.registerModel(RUNTIME_ERRORING_MODEL);
    engine.runtime.spawn("pump", 1);

    for (let i = 0; i < 5; i++) engine.scheduler.tick();
    expect(engine.scheduler.isQuarantined("pump-001")).toBe(true);

    const result = await engine.execute({ type: "unquarantine", assetId: "pump-001" });

    expect(result.success).toBe(true);
    expect(engine.scheduler.isQuarantined("pump-001")).toBe(false);
  });

  test("fails for non-quarantined asset", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({ type: "unquarantine", assetId: "pump-001" });

    expect(result.success).toBe(false);
    expect(result.message).toContain("not quarantined");
  });

  test("fails for nonexistent asset", async () => {
    const engine = createTestEngine();

    const result = await engine.execute({ type: "unquarantine", assetId: "pump-999" });

    expect(result.success).toBe(false);
  });
});

describe("engine.execute() — loadTemplate / unloadTemplate / resetFactory", () => {
  async function templateEngine() {
    const engine = createBareEngine();
    engine.runtime.registerModel(createPumpModel());
    engine.setTemplateLoader(createTestTemplateLoader());
    const write = (spec: TestTemplateFile) => writeTmpFile(`${spec.id}.json`, JSON.stringify(spec));
    return {
      engine,
      alpha: await write({ id: "alpha", name: "Alpha", assets: [{ model: "pump", count: 2 }] }),
      beta: await write({ id: "beta", name: "Beta", assets: [{ model: "pump", count: 1 }] }),
    };
  }

  function ids(result: { readonly data?: unknown }): readonly string[] {
    return (result.data as { assetIds: string[] }).assetIds;
  }

  test("a template loads once: the second load is refused and nothing changes", async () => {
    const { engine, alpha } = await templateEngine();
    const first = await engine.execute({ type: "loadTemplate", templatePath: alpha });
    expect(first.success).toBe(true);
    expect(ids(first)).toEqual(["alpha-pump-001", "alpha-pump-002"]);

    const second = await engine.execute({ type: "loadTemplate", templatePath: alpha });

    expect(second.success).toBe(false);
    expect(second.error).toBe(
      "Template 'alpha' is already loaded. Unload it, or give your bundle a different id.",
    );
    expect(engine.getLoadedTemplates().map((t) => t.assetIds)).toEqual([
      ["alpha-pump-001", "alpha-pump-002"],
    ]);
    for (let i = 0; i < 5; i++) engine.scheduler.tick();
    expect(engine.runtime.getAssetCount()).toBe(2);
    expect(engine.runtime.getAsset("alpha-pump-001")?.members.get("rpm")?.value).toBeGreaterThan(0);
  });

  test("unload resets that template's counters only", async () => {
    const { engine, alpha, beta } = await templateEngine();
    await engine.execute({ type: "loadTemplate", templatePath: alpha });
    await engine.execute({ type: "loadTemplate", templatePath: beta });

    const unloaded = await engine.execute({ type: "unloadTemplate", templateId: "alpha" });
    expect(unloaded.success).toBe(true);
    expect(engine.runtime.getAssetCount()).toBe(1);
    for (let i = 0; i < 3; i++) engine.scheduler.tick();

    const reloaded = await engine.execute({ type: "loadTemplate", templatePath: alpha });
    expect(ids(reloaded)).toEqual(["alpha-pump-001", "alpha-pump-002"]);
    expect(engine.runtime.hasAsset("beta-pump-001")).toBe(true);
    const more = engine.runtime.spawn("pump", 1, { assetPrefix: "beta-pump" });
    expect(more.map((node) => node.id)).toEqual(["beta-pump-002"]);
  });

  test("unload keeps the counter for a standalone asset sharing the template prefix", async () => {
    const { engine, alpha } = await templateEngine();
    engine.runtime.spawn("pump", 1, { assetPrefix: "alpha-pump" });
    const first = await engine.execute({ type: "loadTemplate", templatePath: alpha });
    expect(ids(first)).toEqual(["alpha-pump-002", "alpha-pump-003"]);

    await engine.execute({ type: "unloadTemplate", templateId: "alpha" });
    const reloaded = await engine.execute({ type: "loadTemplate", templatePath: alpha });

    expect(reloaded.success).toBe(true);
    expect(ids(reloaded)).toEqual(["alpha-pump-002", "alpha-pump-003"]);
    expect(engine.runtime.hasAsset("alpha-pump-001")).toBe(true);
  });

  test("unloading a template that is not loaded names what is", async () => {
    const { engine, alpha } = await templateEngine();
    await engine.execute({ type: "loadTemplate", templatePath: alpha });

    const result = await engine.execute({ type: "unloadTemplate", templateId: "gamma" });

    expect(result.success).toBe(false);
    expect(result.message).toBe("Template 'gamma' is not loaded.");
    expect(result.error).toBe("Loaded templates: alpha");
  });

  test("reset clears assets, templates and every counter", async () => {
    const { engine, alpha, beta } = await templateEngine();
    await engine.execute({ type: "loadTemplate", templatePath: alpha });
    await engine.execute({ type: "loadTemplate", templatePath: beta });
    await engine.execute({ type: "spawn", model: "pump", count: 2 });
    const resets: Array<{ assetCount: number; templateCount: number }> = [];
    engine.bus.on("engine:reset", (evt) => resets.push(evt));

    const result = await engine.execute({ type: "resetFactory" });

    expect(result.success).toBe(true);
    expect(resets).toEqual([{ assetCount: 5, templateCount: 2 }]);
    expect(engine.runtime.getAssetCount()).toBe(0);
    expect(engine.getLoadedTemplates()).toEqual([]);
    expect(ids(await engine.execute({ type: "loadTemplate", templatePath: alpha }))).toEqual([
      "alpha-pump-001",
      "alpha-pump-002",
    ]);
    const spawned = await engine.execute({ type: "spawn", model: "pump", count: 1 });
    expect(spawned.data).toEqual(["pump-001"]);
  });

  test("load and unload emit template events and reach the event log", async () => {
    const { engine, alpha } = await templateEngine();
    const seen: string[] = [];
    engine.bus.on("template:loaded", (evt) =>
      seen.push(`loaded ${evt.templateId} ${evt.assetIds.join(",")}`),
    );
    engine.bus.on("template:unloaded", (evt) =>
      seen.push(`unloaded ${evt.templateId} ${evt.assetCount}`),
    );

    await engine.execute({ type: "loadTemplate", templatePath: alpha });
    await engine.execute({ type: "unloadTemplate", templateId: "alpha" });

    expect(seen).toEqual(["loaded alpha alpha-pump-001,alpha-pump-002", "unloaded alpha 2"]);
    const logged = engine
      .getEventLog({ limit: 100 })
      .events.filter((e) => e.type === "template:loaded" || e.type === "template:unloaded")
      .map((e) => [
        e.type,
        "templateId" in e ? e.templateId : "",
        "assetCount" in e ? e.assetCount : -1,
      ]);
    expect(logged.reverse()).toEqual([
      ["template:loaded", "alpha", 2],
      ["template:unloaded", "alpha", 2],
    ]);
  });
});

describe("engine.getState()", () => {
  test("returns models, assets, and config", () => {
    const engine = createTestEngine();

    const state = engine.getState();

    expect(state.factoryName).toBe("test-sim");
    expect(state.models).toHaveLength(1);
    expect(state.models[0]?.name).toBe("pump");
    expect(state.models[0]?.memberCount).toBe(2);
    expect(state.models[0]?.faultCount).toBe(1);
    expect(state.models[0]?.hasLifecycle).toBe(true);

    expect(state.assets).toHaveLength(2);
    expect(state.assets[0]?.id).toBe("pump-001");
    expect(state.assets[0]?.model).toBe("pump");
    expect(state.assets[0]?.isQuarantined).toBe(false);

    expect(state.config.seed).toBe(42);
    expect(state.config.tickIntervalMs).toBe(1000);
    expect(state.config.timeMultiplier).toBe(1);
    expect(state.config.adapters).toEqual([]);
    expect(state.config.template).toBeUndefined();
  });

  test("reflects runtime mutations", async () => {
    const engine = createTestEngine();
    await engine.execute({ type: "removeAsset", assetId: "pump-001" });

    const state = engine.getState();
    expect(state.assets).toHaveLength(1);
    expect(state.assets[0]?.id).toBe("pump-002");
  });

  test("config.timeMultiplier reflects setSpeed changes", async () => {
    const engine = createTestEngine();
    await engine.execute({ type: "setSpeed", multiplier: 5 });

    expect(engine.getState().config.timeMultiplier).toBe(5);
  });

  test("includes template metadata when provided", () => {
    const engine = createEngine({
      factoryName: "test-sim",
      seed: 42,
      tickIntervalMs: 1000,
      timeMultiplier: 1,
      templateMetadata: {
        name: "Smart Factory Production Line",
        path: "/tmp/smart-factory.miravo.yaml",
      },
      persistence: { enabled: false },
    });

    expect(engine.getState().config.template).toEqual({
      name: "Smart Factory Production Line",
      path: "/tmp/smart-factory.miravo.yaml",
    });
  });
});

describe("engine.getMetrics() — fleet metrics", () => {
  test("reports model breakdown", () => {
    const engine = createTestEngine();
    const fleet = engine.getMetrics().fleet;

    expect(fleet.modelBreakdown).toEqual([{ model: "pump", count: 2 }]);
  });

  test("reports lifecycle breakdown", () => {
    const engine = createTestEngine();
    const fleet = engine.getMetrics().fleet;

    expect(fleet.lifecycleBreakdown).toHaveProperty("new");
    expect(fleet.lifecycleBreakdown["new"]).toBe(2);
  });

  test("reports fault breakdown after triggering a fault", async () => {
    const engine = createTestEngine();
    await engine.execute({ type: "triggerFault", assetId: "pump-001", fault: "cavitation" });

    const fleet = engine.getMetrics().fleet;
    expect(fleet.activeFaultCount).toBe(1);
    expect(fleet.faultBreakdown).toEqual([{ fault: "cavitation", count: 1 }]);
  });
});
