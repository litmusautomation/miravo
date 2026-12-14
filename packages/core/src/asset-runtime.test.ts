import { describe, expect, test } from "bun:test";
import type { AssetModel, StateMachineGenerator } from "@miravo/shared";
import { deriveFallbackAssetPrefix, GeneratorConfigError, MiravoError } from "@miravo/shared";
import { deriveAssetPrefix } from "./asset-runtime.ts";
import { ModelCompilationError } from "./model-compiler.ts";
import { createCoreStack, createPumpModel, createSpawnedStack } from "./test-fixtures.ts";

function stateMachineModel(generator: StateMachineGenerator): AssetModel {
  return createPumpModel({
    members: {
      status: {
        kind: "variable",
        data_type: "String",
        access: "read",
        generator,
      },
    },
  });
}

const MIXED_PARAMS_RPM_AND_STRING = {
  rated_rpm: { type: "float" as const, default: 1500, unit: "rpm" },
  control_mode: { type: "string" as const, default: "auto" },
} as const;

const MIXED_PARAMS_RPM_AND_INT = {
  rated_rpm: { type: "float" as const, default: 1500, unit: "rpm" },
  poles: { type: "int" as const, default: 4, unit: "count" },
} as const;

function spawnWithParamsCollectingErrors(
  params: NonNullable<Parameters<typeof createPumpModel>[0]>["parameters"],
  spawnOpts?: Parameters<ReturnType<typeof createCoreStack>["runtime"]["spawn"]>[2],
) {
  const { bus, runtime } = createCoreStack();
  runtime.registerModel(createPumpModel({ parameters: params }));
  const errors: string[] = [];
  bus.on("engine:error", (evt) => errors.push(evt.context));
  const assets = runtime.spawn("pump", 1, spawnOpts);
  const asset = assets[0];
  if (!asset) throw new Error("spawn returned no assets");
  return { bus, runtime, asset: asset, errors };
}

describe("TwinRuntime", () => {
  test("spawn 3, add 2, remove 1: asset count correct", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(
      createPumpModel({
        parameters: {
          rated_rpm: { type: "float", default: 1500, unit: "rpm" },
          rated_flow: { type: "float", default: 100, unit: "m3/h" },
        },
        members: {
          rpm: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "rpm",
            generator: { type: "sine", center: "$param.rated_rpm", amplitude: 50, period: 60 },
          },
          flow: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "m3/h",
            generator: { type: "correlated", source: "rpm", factor: 0.067, offset: 0 },
          },
        },
      }),
    );

    runtime.spawn("pump", 3);
    expect(runtime.getAssetCount()).toBe(3);

    runtime.spawn("pump", 2);
    expect(runtime.getAssetCount()).toBe(5);

    runtime.remove("pump-001");
    expect(runtime.getAssetCount()).toBe(4);
    expect(runtime.getAsset("pump-001")).toBeUndefined();
    expect(runtime.getAsset("pump-002")).toBeDefined();
  });

  test("spawn rejects empty and invalid maintenance triggers before creating assets", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(
      createPumpModel({
        lifecycle: { stages: [{ name: "new", duration_hours: [1, 1], effects: {} }] },
        faults: [{ name: "jam", trigger: { rate_per_hour: 0 }, effects: {} }],
      }),
    );
    for (const maintenance of [
      {},
      { repair_after_s: {} },
      { repair_after_s: { jam: NaN } },
      { after_stage_hours: { new: 0 } },
      { interval_hours: -1 },
    ]) {
      expect(() => runtime.spawn("pump", 1, { maintenance })).toThrow(/maintenance/);
    }
    expect(runtime.getAssetCount()).toBe(0);
  });

  test("spawn rejects count less than 1", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());
    expect(() => runtime.spawn("pump", 0)).toThrow(MiravoError);
  });

  test("spawn rejects non-integer and unbounded counts", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());
    expect(() => runtime.spawn("pump", Number.POSITIVE_INFINITY)).toThrow(MiravoError);
    expect(() => runtime.spawn("pump", 1.5)).toThrow(MiravoError);
  });

  test("spawn rejects unsafe unsBasePath segments", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());
    expect(() => runtime.spawn("pump", 1, { unsBasePath: "site/area/#" })).toThrow(MiravoError);
    expect(() => runtime.spawn("pump", 1, { unsBasePath: "site//line" })).toThrow(MiravoError);
  });

  test("remove cleans up graph node", () => {
    const { runtime, graph } = createCoreStack();
    runtime.registerModel(createPumpModel());

    runtime.spawn("pump", 1, { unsBasePath: "site/area/line" });
    expect(graph.hasNode("pump-001")).toBe(true);

    runtime.remove("pump-001");
    expect(graph.hasNode("pump-001")).toBe(false);
  });

  test("emits asset:created and asset:removed events", () => {
    const { runtime, bus } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const created: string[] = [];
    const removed: string[] = [];
    bus.on("asset:created", (evt) => created.push(evt.id));
    bus.on("asset:removed", (evt) => removed.push(evt.id));

    runtime.spawn("pump", 2);
    expect(created).toEqual(["pump-001", "pump-002"]);

    runtime.remove("pump-001");
    expect(removed).toEqual(["pump-001"]);
  });

  test("asset:created event has assetType and browsePath", () => {
    const { runtime, bus } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const events: { id: string; assetType: string; browsePath: readonly string[] }[] = [];
    bus.on("asset:created", (evt) => events.push(evt));

    runtime.spawn("pump", 1, { unsBasePath: "site/area" });

    expect(events).toHaveLength(1);
    expect(events[0]?.assetType).toBe("pump");
    expect(events[0]?.browsePath).toEqual(["site", "area", "pump-001"]);
  });

  test("spawn stores protocol scope on assets and graph nodes", () => {
    const { runtime, graph } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const [asset] = runtime.spawn("pump", 1, { protocolScope: ["modbus"] });

    expect(asset?.protocolScope).toEqual(["modbus"]);
    expect(graph.snapshot().assets.get("pump-001")?.protocolScope).toEqual(["modbus"]);
  });

  test("100 pumps with 5% variation have parameter spread", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const assets = runtime.spawn("pump", 100, { variation: 0.05 });

    const rpms = assets.map((inst) => Number(inst.parameters["rated_rpm"] ?? 0));
    const minRpm = Math.min(...rpms);
    const maxRpm = Math.max(...rpms);

    expect(minRpm).toBeGreaterThanOrEqual(1500 * 0.95);
    expect(maxRpm).toBeLessThanOrEqual(1500 * 1.05);

    const unique = new Set(rpms);
    expect(unique.size).toBeGreaterThan(1);
  });

  test("property defaults are populated into node.members", () => {
    const { runtime, graph } = createCoreStack();
    runtime.registerModel(
      createPumpModel({
        parameters: {
          motor_power_kw: { type: "float" as const, default: 15 },
        },
        members: {
          rpm: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "rpm",
            generator: { type: "sine", center: 1500, amplitude: 10, period: 60 },
          },
          serial_number: {
            kind: "property",
            data_type: "String",
            access: "read",
            default: "SN-0000",
          },
          rated_power: {
            kind: "property",
            data_type: "Double",
            access: "read",
            unit: "kW",
            default: "$param.motor_power_kw",
          },
        },
      }),
    );

    const [asset] = runtime.spawn("pump", 1);

    const sn = asset?.members.get("serial_number");
    expect(sn?.value).toBe("SN-0000");
    expect(sn?.quality).toBe("good");

    const rp = asset?.members.get("rated_power");
    expect(rp?.value).toBe(15);

    const snap = graph.snapshot();
    const nodeSnap = snap.assets.get(asset?.id ?? "");
    expect(nodeSnap?.members.get("serial_number")?.value).toBe("SN-0000");
    expect(nodeSnap?.members.get("rated_power")?.value).toBe(15);
  });

  test("variation preserves integer semantics for int parameters", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel({ parameters: MIXED_PARAMS_RPM_AND_INT }));

    const assets = runtime.spawn("pump", 50, { variation: 0.2 });
    const poleValues = assets.map((asset) => asset.parameters["poles"]);

    expect(poleValues.every((value) => Number.isSafeInteger(value))).toBe(true);
  });

  test("deriveInstancePrefix shortens model names", () => {
    expect(deriveAssetPrefix("centrifugal-pump")).toBe("pump");
    expect(deriveAssetPrefix("temperature_controller")).toBe("controller");
    expect(deriveAssetPrefix("pump")).toBe("pump");
    expect(deriveAssetPrefix("conveyor-belt")).toBe("belt");
  });

  test("deriveFallbackInstancePrefix keeps a full slug for collisions", () => {
    expect(deriveFallbackAssetPrefix("le-stress-mqtt")).toBe("le-stress-mqtt");
    expect(deriveFallbackAssetPrefix("temperature_controller")).toBe("temperature_controller");
  });

  test("spawn falls back to the model slug when the short derived prefix is reserved", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const centrifugalModel = createPumpModel();
    centrifugalModel.model = { name: "centrifugal-pump" };
    runtime.registerModel(centrifugalModel);

    runtime.spawn("pump", 1);
    const [asset] = runtime.spawn("centrifugal-pump", 1);

    expect(asset?.id).toBe("centrifugal-pump-001");
    expect(runtime.getAssetCount()).toBe(2);
    expect(runtime.getAsset("pump-001")?.assetType).toBe("pump");
    expect(runtime.getAsset("centrifugal-pump-001")?.assetType).toBe("centrifugal-pump");
  });

  test("restoreInstance preserves fallback-prefix ownership across restart", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const centrifugalModel = createPumpModel();
    centrifugalModel.model = { name: "centrifugal-pump" };
    runtime.registerModel(centrifugalModel);

    runtime.restoreAsset({
      id: "centrifugal-pump-001",
      model: "centrifugal-pump",
      browsePath: ["area-a", "centrifugal-pump-001"],
      parameters: {},
      lifecycleStage: "normal",
      operatingHours: 0,
      activeFaults: [],
      observationState: {},
      faultState: {},
    });

    const [reSpawned] = runtime.spawn("centrifugal-pump", 1);
    expect(reSpawned?.id).toBe("centrifugal-pump-002");
  });

  test("spawn accepts an exact asset name override", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const [asset] = runtime.spawn("pump", 1, { assetName: "line-a-pump-009" });

    expect(asset?.id).toBe("line-a-pump-009");
    expect(runtime.getAsset("line-a-pump-009")).toBeDefined();
  });

  test("spawn accepts a custom generated prefix override", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());

    const assets = runtime.spawn("pump", 2, { assetPrefix: "line-a-pump" });

    expect(assets.map((asset) => asset.id)).toEqual(["line-a-pump-001", "line-a-pump-002"]);
  });

  test("spawn rejects exact asset names with count greater than one", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());

    expect(() => runtime.spawn("pump", 2, { assetName: "line-a-pump-009" })).toThrow(MiravoError);
  });

  test("spawn throws GeneratorConfigError when random-walk min >= max", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(
      createPumpModel({
        members: {
          temp: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "degC",
            generator: { type: "random-walk", min: 100, max: 50, step: 1 },
          },
        },
      }),
    );

    expect(() => runtime.spawn("pump", 1)).toThrow(GeneratorConfigError);
  });

  test("spawn throws GeneratorConfigError when state-machine initial not in states", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(
      stateMachineModel({
        type: "state-machine",
        states: ["on", "off"],
        initial: "broken",
        transitions: [{ from: "on", to: "off", rate_per_hour: 360 }],
      }),
    );

    expect(() => runtime.spawn("pump", 1)).toThrow(GeneratorConfigError);
  });

  test("registerModel throws ModelCompilationError on circular correlated members A→B→A", () => {
    expect(() =>
      createCoreStack().runtime.registerModel(
        createPumpModel({
          members: {
            a: {
              kind: "variable",
              data_type: "Double",
              access: "read",
              unit: "pu",
              generator: { type: "correlated", source: "b", factor: 1, offset: 0 },
            },
            b: {
              kind: "variable",
              data_type: "Double",
              access: "read",
              unit: "pu",
              generator: { type: "correlated", source: "a", factor: 1, offset: 0 },
            },
          },
        }),
      ),
    ).toThrow(ModelCompilationError);
  });

  test("spawn throws GeneratorConfigError when state-machine transition references invalid state", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(
      stateMachineModel({
        type: "state-machine",
        states: ["on", "off"],
        initial: "on",
        transitions: [{ from: "on", to: "exploded", rate_per_hour: 360 }],
      }),
    );

    expect(() => runtime.spawn("pump", 1)).toThrow(GeneratorConfigError);
  });

  test("registerModel throws ModelCompilationError for misordered correlated members", () => {
    expect(() =>
      createCoreStack().runtime.registerModel(
        createPumpModel({
          members: {
            flow: {
              kind: "variable",
              data_type: "Double",
              access: "read",
              unit: "m3/h",
              generator: { type: "correlated", source: "rpm", factor: 1, offset: 0 },
            },
            rpm: {
              kind: "variable",
              data_type: "Double",
              access: "read",
              unit: "rpm",
              generator: { type: "noise", center: 100, stddev: 0 },
            },
          },
        }),
      ),
    ).toThrow(ModelCompilationError);
  });

  describe("setParameter validation", () => {
    test("rejects an out-of-range atomic batch without state or successful events", () => {
      const { runtime, bus } = createCoreStack();
      runtime.registerModel(
        createPumpModel({
          parameters: {
            rated_rpm: { type: "float", default: 1500, min: 0, max: 2000 },
            poles: { type: "int", default: 4, min: 2, max: 8 },
          },
        }),
      );
      const asset = runtime.spawn("pump", 1)[0];
      if (!asset) throw new Error("Expected spawned asset");
      const events: string[] = [];
      bus.on("*", (type) => events.push(type));
      const before = asset.parameters;
      const result = runtime.setParametersAtomic(asset.id, [
        { parameter: "rated_rpm", value: 1800 },
        { parameter: "poles", value: 10 },
      ]);
      expect(asset.parameters).toBe(before);
      expect(result).toMatchObject({ success: false, reason: "out-of-range" });
      expect(events).toEqual([]);
      for (const [rpm, poles] of [
        [0, 2],
        [2000, 8],
      ] as const) {
        expect(
          runtime.setParametersAtomic(asset.id, [
            { parameter: "rated_rpm", value: rpm },
            { parameter: "poles", value: poles },
          ]),
        ).toEqual({ success: true });
        expect(asset.parameters["rated_rpm"]).toBe(rpm);
        expect(asset.parameters["poles"]).toBe(poles);
      }
      expect(events).toEqual(["runtime:changed", "runtime:changed"]);
    });
    test("returns a validation failure for unknown parameter name", () => {
      const { bus, runtime, asset } = createSpawnedStack();

      const errors: string[] = [];
      bus.on("engine:error", (evt) => errors.push(evt.context));

      expect(runtime.setParameter(asset.id, "nonexistent_param", 1500)).toMatchObject({
        success: false,
        reason: "not-found",
      });

      expect(errors).toEqual([]);
      expect(asset.parameters["nonexistent_param"]).toBeUndefined();
    });

    test("returns validation failures for non-finite values", () => {
      const { bus, runtime, asset } = createSpawnedStack();

      const errors: { context: string }[] = [];
      bus.on("engine:error", (evt) => errors.push({ context: evt.context }));

      for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(runtime.setParameter(asset.id, "rated_rpm", value)).toMatchObject({
          success: false,
          reason: "type-mismatch",
        });
      }

      expect(errors).toEqual([]);
      expect(asset.parameters["rated_rpm"]).toBe(1500);
    });

    test("setParameter updates the live asset without changing existing snapshots", () => {
      const { bus, runtime, graph, asset } = createSpawnedStack();
      const snappedNode = graph.snapshot().assets.get(asset.id);
      const errors: string[] = [];
      bus.on("engine:error", (event) => errors.push(event.context));

      expect(runtime.setParameter(asset.id, "rated_rpm", 2000)).toEqual({ success: true });

      expect(errors).toEqual([]);
      expect(asset.parameters["rated_rpm"]).toBe(2000);
      expect(snappedNode?.parameters["rated_rpm"]).toBe(1500);
    });

    test("returns a validation failure for non-numeric parameter type", () => {
      const { runtime, asset, errors } = spawnWithParamsCollectingErrors(
        MIXED_PARAMS_RPM_AND_STRING,
      );

      expect(runtime.setParameter(asset.id, "control_mode", 1)).toMatchObject({
        success: false,
        reason: "not-writable",
      });

      expect(errors).toEqual([]);
      expect(asset.parameters["control_mode"]).toBe("auto");
    });

    test("returns a validation failure when int parameter is set to a non-integer value", () => {
      const { runtime, asset, errors } = spawnWithParamsCollectingErrors(MIXED_PARAMS_RPM_AND_INT);

      expect(runtime.setParameter(asset.id, "poles", 3.5)).toMatchObject({
        success: false,
        reason: "type-mismatch",
      });

      expect(errors).toEqual([]);
      expect(asset.parameters["poles"]).toBe(4);
    });
  });

  describe("parameterOverrides validation", () => {
    test.each([
      { name: "rated_rpm", value: -1, allowed: "between 0 and 2000" },
      { name: "rated_rpm", value: 2001, allowed: "between 0 and 2000" },
      { name: "poles", value: 1, allowed: "between 2 and 8" },
      { name: "poles", value: 9, allowed: "between 2 and 8" },
      { name: "poles", value: 3.5, allowed: "a safe integer" },
      { name: "min_only", value: -0.5, allowed: "at least 0" },
      { name: "max_only", value: 50.5, allowed: "at most 50" },
      { name: "free_count", value: 3.7, allowed: "a safe integer" },
      { name: "rated_rpm", value: Number.NaN, allowed: "a finite number" },
    ])(
      "rejects invalid spawn override $name=$value before any assets, IDs or error events",
      ({ name, value, allowed }) => {
        const { runtime, bus, graph } = createCoreStack();
        runtime.registerModel(
          createPumpModel({
            parameters: {
              rated_rpm: { type: "float", default: 1500, min: 0, max: 2000 },
              poles: { type: "int", default: 4, min: 2, max: 8 },
              min_only: { type: "float", default: 100, min: 0 },
              max_only: { type: "float", default: 10, max: 50 },
              free_count: { type: "int", default: 4 },
            },
          }),
        );
        const events: string[] = [];
        bus.on("*", (type) => events.push(type));
        expect(() => runtime.spawn("pump", 2, { parameterOverrides: { [name]: value } })).toThrow(
          `expected ${allowed}`,
        );
        expect(runtime.getAssetCount()).toBe(0);
        expect(graph.snapshot().assets.size).toBe(0);
        expect(events).toEqual([]);
        const asset = runtime.spawn("pump", 1, {
          parameterOverrides: { rated_rpm: 2000, poles: 8 },
        })[0];
        expect(asset?.id).toBe("pump-001");
        expect(asset?.parameters).toEqual({
          rated_rpm: 2000,
          poles: 8,
          min_only: 100,
          max_only: 10,
          free_count: 4,
        });
      },
    );
    function spawnWithOverridesCollectingErrors(overrides: Record<string, number>): {
      errors: string[];
    } {
      const { bus, runtime } = createCoreStack();
      runtime.registerModel(createPumpModel());
      const errors: string[] = [];
      bus.on("engine:error", (evt) => errors.push(evt.context));
      runtime.spawn("pump", 1, { parameterOverrides: overrides });
      return { errors };
    }

    test("emits engine:error for unknown parameterOverrides keys", () => {
      const { errors } = spawnWithOverridesCollectingErrors({ typo_rpm: 1500 });
      expect(errors).toContain('spawn:unknown-parameter model="pump"');
    });

    test("does not emit engine:error when all parameterOverrides keys are valid", () => {
      const { errors } = spawnWithOverridesCollectingErrors({ rated_rpm: 1800 });
      expect(errors).toHaveLength(0);
    });

    test("valid override is applied and unknown key is reported but does not block spawn", () => {
      const { bus, runtime } = createCoreStack();
      runtime.registerModel(createPumpModel());

      const errors: string[] = [];
      bus.on("engine:error", () => errors.push("error"));

      const assets = runtime.spawn("pump", 1, {
        parameterOverrides: { rated_rpm: 2000, nonexistent: 99 },
      });

      expect(assets).toHaveLength(1);
      expect(assets[0]?.parameters["rated_rpm"]).toBe(2000);
      expect(errors).toHaveLength(1);
    });

    test("emits engine:error for non-numeric parameterOverrides keys", () => {
      const { asset, errors } = spawnWithParamsCollectingErrors(MIXED_PARAMS_RPM_AND_STRING, {
        parameterOverrides: { rated_rpm: 1900, control_mode: 1 },
      });

      expect(errors).toContain('spawn:non-numeric-parameter-override model="pump"');
      expect(asset.parameters["rated_rpm"]).toBe(1900);
      expect(asset.parameters["control_mode"]).toBe("auto");
    });
  });
});

describe("AssetRuntime.setTemplateRandomFaults", () => {
  test("disables random faults only for assets of that template", () => {
    const { runtime } = createCoreStack();
    runtime.registerModel(createPumpModel());
    runtime.setTemplateRandomFaults("quiet", false);
    const quiet = runtime.spawn("pump", 1, { templateId: "quiet", assetName: "q-001" })[0];
    const noisy = runtime.spawn("pump", 1, { templateId: "noisy", assetName: "n-001" })[0];
    const standalone = runtime.spawn("pump", 1, { assetName: "s-001" })[0];
    expect(quiet?.randomFaults).toBe(false);
    expect(noisy?.randomFaults).toBeUndefined();
    expect(standalone?.randomFaults).toBeUndefined();
    runtime.setTemplateRandomFaults("quiet", true);
    expect(
      runtime.spawn("pump", 1, { templateId: "quiet", assetName: "q-002" })[0]?.randomFaults,
    ).toBeUndefined();
  });
});

describe("AssetRuntime.writeMember", () => {
  function rangedRuntime(onError?: (message: string) => void) {
    const { runtime, bus } = createCoreStack();
    if (onError) bus.on("engine:error", (e) => onError(e.error.message));
    runtime.registerModel(
      createPumpModel({
        members: {
          setpoint: {
            kind: "variable",
            data_type: "Double",
            access: "readwrite",
            eu_range: [0, 10],
            default: 5,
          },
          count: { kind: "variable", data_type: "UInt16", access: "readwrite", default: 0 },
          readback: { kind: "variable", data_type: "Double", access: "read", default: 1 },
        },
      }),
    );
    runtime.spawn("pump", 1);
    return runtime;
  }

  test("accepts values on the eu_range bounds and stores them", () => {
    const runtime = rangedRuntime();

    expect(runtime.writeMember("pump-001", "setpoint", 0)).toEqual({ success: true });
    expect(runtime.writeMember("pump-001", "setpoint", 10)).toEqual({ success: true });
    expect(runtime.getAsset("pump-001")?.members.get("setpoint")?.value).toBe(10);
  });

  test("rejects values outside eu_range without changing the member", () => {
    const runtime = rangedRuntime();

    for (const value of [10.001, -0.001, 1000]) {
      const result = runtime.writeMember("pump-001", "setpoint", value);
      expect(result).toEqual({
        success: false,
        reason: "out-of-range",
        message: `setMemberValue("pump-001", "setpoint"): value ${value} is outside eu_range [0, 10].`,
        fix: "Write a value between 0 and 10.",
      });
    }
    expect(runtime.setMemberValue("pump-001", "setpoint", 11)).toBe(false);
    expect(runtime.getAsset("pump-001")?.members.get("setpoint")?.value).toBe(5);
  });

  test("a rejected write is reported in the result, not as an engine error", () => {
    const errors: string[] = [];
    const runtime = rangedRuntime((message) => errors.push(message));

    for (let i = 0; i < 20; i++) {
      expect(runtime.writeMember("pump-001", "setpoint", 1000).success).toBe(false);
    }
    expect(runtime.writeMember("pump-001", "readback", 2).success).toBe(false);
    expect(runtime.writeMember("missing-001", "setpoint", 2).success).toBe(false);
    expect(errors).toEqual([]);
  });

  test("reports non-finite and wrong-type values as type-mismatch", () => {
    const runtime = rangedRuntime();

    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, "5", true]) {
      const result = runtime.writeMember("pump-001", "setpoint", value);
      expect(result.success).toBe(false);
      expect(result.success === false && result.reason).toBe("type-mismatch");
    }
    expect(runtime.writeMember("pump-001", "count", 1.5)).toMatchObject({
      reason: "type-mismatch",
    });
  });

  test("reports read-only, unknown member and unknown asset with distinct reasons", () => {
    const runtime = rangedRuntime();

    expect(runtime.writeMember("pump-001", "readback", 2)).toMatchObject({
      reason: "not-writable",
    });
    expect(runtime.writeMember("pump-001", "nope", 2)).toMatchObject({ reason: "not-found" });
    expect(runtime.writeMember("ghost-001", "setpoint", 2)).toMatchObject({ reason: "not-found" });
  });
});
