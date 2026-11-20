import { describe, expect, test } from "bun:test";
import type { AssetModel } from "@miravo/shared";
import { createBareSchedulerStack } from "./test-fixtures.ts";

function counterModel(): AssetModel {
  return {
    schema_version: "2",
    model: { name: "counter" },
    members: {
      rate: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: { type: "step", values: [1, 1], interval: 60 },
      },
      slow_count: {
        kind: "variable",
        data_type: "UInt32",
        access: "read",
        unit: "count",
        generator: {
          type: "integrator",
          initial_value: 0,
          gain: 0.4,
          bias_rate: 0,
          min: 0,
          max: 4294967295,
          wrap: false,
          wrap_at: null,
          input: { member: "rate" },
        },
      },
      noisy_count: {
        kind: "variable",
        data_type: "UInt32",
        access: "read",
        eu_range: [0, 100],
        observation_effects: [{ type: "white_noise", strength: 1, scale: 3 }],
        generator: { type: "noise", center: 10.5, stddev: 4 },
      },
      huge_u16: {
        kind: "variable",
        data_type: "UInt16",
        access: "read",
        generator: { type: "step", values: [70000.9, 70000.9], interval: 60 },
      },
      negative_u32: {
        kind: "variable",
        data_type: "UInt32",
        access: "read",
        generator: { type: "step", values: [-5.5, -5.5], interval: 60 },
      },
      signed: {
        kind: "variable",
        data_type: "Int32",
        access: "read",
        generator: { type: "step", values: [-2.7, -2.7], interval: 60 },
      },
      real: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: { type: "step", values: [2.7, 2.7], interval: 60 },
      },
    },
  };
}

describe("integer data types", () => {
  test("publish whole numbers, truncate toward zero and clamp to the type range", () => {
    const { runtime, graph, scheduler, bus } = createBareSchedulerStack();
    const errors: string[] = [];
    bus.on("engine:error", (e) => errors.push(e.error.message));
    runtime.registerModel(counterModel());
    const [asset] = runtime.spawn("counter", 1);
    const id = asset?.id ?? "";
    const slow: unknown[] = [];
    const noisy: number[] = [];

    for (let i = 0; i < 12; i++) {
      scheduler.tick();
      const members = graph.getNode(id)?.members;
      slow.push(members?.get("slow_count")?.value);
      noisy.push(Number(members?.get("noisy_count")?.value));
      expect(members?.get("huge_u16")?.value).toBe(65535);
      expect(members?.get("negative_u32")?.value).toBe(0);
      expect(members?.get("signed")?.value).toBe(-2);
      expect(members?.get("real")?.value).toBe(2.7);
    }

    expect(noisy.every((v) => Number.isInteger(v) && v >= 0 && v <= 100)).toBe(true);
    expect(new Set(noisy).size).toBeGreaterThan(2);
    expect(slow).toEqual([0, 0, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4]);
    expect(graph.getNode(id)?.previousProcessValues.get("slow_count")).toBe(4);
    expect(errors).toEqual([]);
  });
});
