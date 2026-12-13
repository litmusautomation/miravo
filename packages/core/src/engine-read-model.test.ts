import { beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { AssetModel } from "@miravo/shared";
import { loadAssetModel } from "./config-loader.ts";
import type { Engine } from "./engine.ts";
import { createEngine } from "./engine.ts";

const MINIMAL_MODEL = {
  schema_version: "2",
  model: { name: "test-pump", description: "Test pump model" },
  members: {
    speed: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      unit: "rpm",
      eu_range: [0, 3600],
      generator: { type: "sine", center: 1500, amplitude: 500, period: 60 },
    },
    running: {
      kind: "variable",
      data_type: "String",
      access: "read",
      binding: {
        type: "availability-state",
        member: "speed",
        operator: ">",
        threshold: 0,
        running_state: "running",
        stopped_state: "stopped",
        faulted_state: "faulted",
      },
    },
    serial: {
      kind: "property",
      data_type: "String",
      access: "read",
      default: "SN-0001",
    },
  },
  parameters: {
    rated_rpm: { type: "float", default: 3000, unit: "rpm" },
    max_pressure: { type: "int", default: 10, unit: "bar" },
  },
  methods: {
    SetSpeed: {
      description: "Set pump speed",
      input_arguments: {
        speed_rpm: { data_type: "Double", description: "Target RPM" },
      },
      output_arguments: {
        accepted: { data_type: "Boolean", description: "Whether the command was accepted" },
      },
      runtime: {
        type: "set-members",
        writes: [{ member: "speed", argument: "speed_rpm" }],
      },
    },
  },
  lifecycle: {
    stages: [
      { name: "normal", duration_hours: [5000, 8000], effects: {} },
      { name: "degraded", duration_hours: [2000, 3000], effects: {} },
    ],
  },
  faults: [
    {
      name: "cavitation",
      trigger: { rate_per_hour: 3.6 },
      effects: {},
    },
  ],
} satisfies AssetModel;

describe("Engine Read Model", () => {
  let engine: Engine;

  beforeEach(() => {
    engine = createEngine({
      factoryName: "test-read-model",
      seed: 42,
      persistence: { enabled: false },
    });
    engine.runtime.registerModel(MINIMAL_MODEL);
    engine.runtime.spawn("test-pump", 2, { unsBasePath: "site/line-1" });
  });

  test("discovery exposes only executable controls with authoritative parameter values and limits", async () => {
    engine.runtime.registerModel({
      schema_version: "2",
      model: { name: "controlled" },
      parameters: {
        target: { type: "float", default: 5, min: 0, max: 10, unit: "bar" },
        mode: { type: "string", default: "auto" },
      },
      members: {
        command: {
          kind: "variable",
          data_type: "String",
          access: "readwrite",
          default: "auto",
          enum_values: ["auto", "manual"],
        },
        readback: { kind: "variable", data_type: "Double", access: "read", default: 5 },
        bound: {
          kind: "variable",
          data_type: "Boolean",
          access: "readwrite",
          binding: { type: "fault-active" },
        },
        serial: { kind: "property", data_type: "String", access: "readwrite", default: "SN1" },
      },
      methods: {
        Manual: {
          runtime: { type: "set-members", writes: [{ member: "command", value: "manual" }] },
        },
        Descriptive: { description: "No implementation" },
      },
      faults: [
        {
          name: "jam",
          trigger: { rate_per_hour: 0 },
          production_effect: "stop",
          effects: { readback: { multiplier: 0 } },
        },
      ],
    });
    const asset = engine.runtime.spawn("controlled", 1)[0];
    if (!asset) throw new Error("Expected controlled asset");
    expect(
      (
        await engine.execute({
          type: "setParameter",
          assetId: asset.id,
          parameter: "target",
          value: 7,
        })
      ).success,
    ).toBe(true);
    const detail = engine.getAssetDetail(asset.id);
    const snapshot = engine.getAssetDetails().find((candidate) => candidate.id === asset.id);
    expect(detail?.parameters).toEqual({
      target: { value: 7, type: "float", unit: "bar", min: 0, max: 10, settable: true },
      mode: { value: "auto", type: "string", settable: false },
    });
    expect(detail?.controls).toEqual({
      members: [{ name: "command", dataType: "String", enum: ["auto", "manual"] }],
      methods: [
        {
          name: "Manual",
          arguments: {},
          runtime: { type: "set-members", writes: [{ member: "command", value: "manual" }] },
        },
      ],
      faults: [{ name: "jam", productionEffect: "stop", effects: { readback: { multiplier: 0 } } }],
    });
    expect(snapshot?.parameters).toEqual(detail?.parameters);
    expect(snapshot?.controls).toEqual(detail?.controls);
    expect(engine.invokeMethod(asset.id, "Manual").success).toBe(true);
    expect(
      engine
        .getAssetDetails()
        .find((candidate) => candidate.id === asset.id)
        ?.members.find((member) => member.name === "command")?.value,
    ).toBe("manual");
  });

  async function spawnBuiltin(name: string) {
    const path = resolve(import.meta.dir, "../../content/models", `${name}.asset.yaml`);
    engine.runtime.registerModel(await loadAssetModel(path));
    const [asset] = engine.runtime.spawn(name, 1);
    if (!asset) throw new Error(`Expected ${name}`);
    return asset.id;
  }

  function controls(id: string) {
    const detail = engine.getAssetDetail(id)?.controls;
    expect(engine.getAssetDetails().find((asset) => asset.id === id)?.controls).toEqual(detail);
    return {
      members: detail?.members.map(({ name }) => name),
      methods: detail?.methods.map(({ name }) => name),
    };
  }

  test("metering hides local tank controls until local operation resumes", async () => {
    const id = await spawnBuiltin("storage-tank");
    expect(engine.runtime.setParameter(id, "metered", 1).success).toBe(true);
    expect(controls(id)).toEqual({ members: [], methods: ["ResetFault"] });
    expect(engine.runtime.writeMember(id, "outlet_valve_position", 50)).toMatchObject({
      reason: "not-writable",
    });
    expect(engine.invokeMethod(id, "StartFill").success).toBe(false);
    expect(engine.getAssetDetail(id)?.members["fill_command"]?.value).toBe(false);

    expect(engine.runtime.setParameter(id, "metered", 0).success).toBe(true);
    expect(controls(id).members).toContain("outlet_valve_position");
    expect(controls(id).methods).toContain("StartFill");
    expect(engine.invokeMethod(id, "StartFill").success).toBe(true);
    expect(engine.getAssetDetail(id)?.members["fill_command"]?.value).toBe(true);
  });

  test("station mode rejects the entire belt stop but leaves run_command usable", async () => {
    const id = await spawnBuiltin("belt-conveyor");
    expect(controls(id).methods).toContain("Stop");
    expect(engine.runtime.setParameter(id, "station_mode", 1).success).toBe(true);
    expect(controls(id)).toEqual({ members: ["run_command"], methods: ["ResetFault", "Maintain"] });
    expect(engine.runtime.writeMember(id, "speed_setpoint", 1)).toMatchObject({
      reason: "not-writable",
    });
    expect(engine.invokeMethod(id, "Stop").success).toBe(false);
    expect(engine.getAssetDetail(id)?.members["run_command"]?.value).toBe(true);
    expect(engine.runtime.setMemberValue(id, "run_command", false)).toBe(true);
    expect(engine.getAssetDetail(id)?.members["run_command"]?.value).toBe(false);

    expect(engine.runtime.setParameter(id, "station_mode", 0).success).toBe(true);
    expect(controls(id).members).toContain("speed_setpoint");
    expect(controls(id).methods).toContain("Start");
    expect(engine.invokeMethod(id, "Start").success).toBe(true);
    expect(engine.getAssetDetail(id)?.members["run_command"]?.value).toBe(true);
    expect(engine.getAssetDetail(id)?.members["speed_setpoint"]?.value).toBe(1.5);
  });

  describe("getInstanceDetail", () => {
    test("should include members with metadata", async () => {
      await engine.start();
      const waitForTick = new Promise<void>((resolve) => {
        engine.bus.on("tick:complete", () => resolve());
      });
      return waitForTick.then(async () => {
        const id = engine.getState().assets[0]?.id;
        expect(id).toBeDefined();
        const detail = engine.getAssetDetail(id as string);
        expect(detail).toBeDefined();

        const speed = detail?.members["speed"];
        expect(speed).toBeDefined();
        expect(speed?.meta.kind).toBe("variable");
        expect(speed?.meta.dataType).toBe("Double");
        expect(speed?.meta.unit).toBe("rpm");
        expect(speed?.meta.euRange).toEqual([0, 3600]);
        expect(speed?.quality).toBe("good");
        await engine.stop();
      });
    });
  });

  describe("getEventLog", () => {
    test("should have asset:created events from spawn", () => {
      const result = engine.getEventLog();
      expect(result.events.length).toBeGreaterThanOrEqual(2);
      const createdEvents = result.events.filter((e) => e.type === "asset:created");
      expect(createdEvents).toHaveLength(2);
    });

    test("applies the type filter to live engine events", async () => {
      const assetId = engine.getState().assets[0]?.id;
      if (!assetId) throw new Error("Expected a spawned pump");
      await engine.execute({ type: "triggerFault", assetId, fault: "cavitation" });
      await engine.execute({ type: "clearFault", assetId, fault: "cavitation" });

      const triggered = engine.getEventLog({ type: "fault:triggered" });
      expect(triggered.events).toEqual([
        expect.objectContaining({ type: "fault:triggered", assetId, fault: "cavitation" }),
      ]);

      const cleared = engine.getEventLog({ type: "fault:cleared" });
      expect(cleared.events).toEqual([
        expect.objectContaining({ type: "fault:cleared", assetId, fault: "cavitation" }),
      ]);
    });
  });

  describe("engine:state-changed events", () => {
    test("should emit on start", async () => {
      const events: Array<{ from: string; to: string }> = [];
      engine.bus.on("engine:state-changed", (e) => events.push(e));
      await engine.start();

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ from: "idle", to: "running" });
    });

    test("should emit on pause and resume", async () => {
      const events: Array<{ from: string; to: string }> = [];
      await engine.start();
      engine.bus.on("engine:state-changed", (e) => events.push(e));

      await engine.execute({ type: "pause" });
      await engine.execute({ type: "resume" });

      expect(events).toHaveLength(2);
      expect(events[0]).toEqual({ from: "running", to: "paused" });
      expect(events[1]).toEqual({ from: "paused", to: "running" });
    });

    test("should emit on stop", async () => {
      const events: Array<{ from: string; to: string }> = [];
      await engine.start();
      engine.bus.on("engine:state-changed", (e) => events.push(e));

      await engine.stop();

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ from: "running", to: "stopped" });
    });

    test("appear in the event log in reverse transition order", async () => {
      await engine.start();
      await engine.execute({ type: "pause" });

      const result = engine.getEventLog({ type: "engine:state-changed" });
      await engine.stop();
      expect(result.events).toEqual([
        expect.objectContaining({ type: "engine:state-changed", from: "running", to: "paused" }),
        expect.objectContaining({ type: "engine:state-changed", from: "idle", to: "running" }),
      ]);
    });
  });
});
