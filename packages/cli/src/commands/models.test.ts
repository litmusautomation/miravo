import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadAssetModel } from "@miravo/core";
import { AssetModelSchema, type GeneratorConfig } from "@miravo/shared";
import { stripAnsi } from "consola/utils";
import { configureLogger } from "../logger.ts";
import { runCliCommand } from "./cli-test-setup.ts";
import { formatGeneratorSummary, formatModelInspect } from "./models.ts";

configureLogger({ quiet: true });

const modelsDir = resolve(import.meta.dir, "..", "..", "..", "content", "models");

beforeEach(() => {
  process.exitCode = 0;
});

afterEach(() => {
  process.exitCode = 0;
});

describe("formatGeneratorSummary", () => {
  const cases: [string, GeneratorConfig, string][] = [
    ["sine", { type: "sine", center: 1500, amplitude: 50, period: 60 }, "sine (center: 1500)"],
    ["noise", { type: "noise", center: 3.5, stddev: 0.5 }, "noise (center: 3.5)"],
    [
      "correlated",
      { type: "correlated", source: "rpm", factor: 0.007, offset: 2 },
      "correlated (source: rpm)",
    ],
    ["random-walk", { type: "random-walk", min: 0, max: 360, step: 5 }, "random-walk (0..360)"],
    ["step", { type: "step", values: [100, 75, 50, 75, 100], interval: 300 }, "step (5 values)"],
    [
      "state-machine",
      {
        type: "state-machine",
        states: ["idle", "running", "cooldown"],
        initial: "idle",
        transitions: [{ from: "idle", to: "running" }],
      },
      "state-machine (3 states)",
    ],
    [
      "health-dependent",
      {
        type: "health-dependent",
        stages: {
          healthy: { type: "noise", center: 1.5, stddev: 0.3 },
          degraded: { type: "noise", center: 3.5, stddev: 0.8 },
        },
      },
      "health-dependent (2 stages)",
    ],
    [
      "gate",
      {
        type: "gate",
        enabled_member: "run_command",
        input: { member: "speed_command" },
        disabled_value: 0,
      },
      "gate (enabled: run_command)",
    ],
  ];

  test.each(cases)("%s → %s", (_label, config, expected) => {
    expect(formatGeneratorSummary(config)).toBe(expected);
  });
});

describe("formatModelInspect", () => {
  test("model with parameters, lifecycle, and faults shows all sections", async () => {
    const model = await loadAssetModel(resolve(modelsDir, "centrifugal-pump.asset.yaml"));
    const raw = formatModelInspect(
      model,
      resolve(modelsDir, "centrifugal-pump.asset.yaml"),
      "built-in",
    );
    const output = stripAnsi(raw);

    expect(output).toContain("centrifugal-pump");
    expect(output).toContain("Parameters:");
    expect(output).toContain("rated_rpm");
    expect(output).toContain(`Members (${Object.keys(model.members).length}):`);
    expect(output).toContain(`Methods (${Object.keys(model.methods ?? {}).length}):`);
    expect(output).toContain("availability_state");
    expect(output).toContain("Lifecycle: healthy");
    expect(output).toContain("\u2192");
    expect(output).toContain("Faults:");
    expect(output).toContain("Source: built-in");
  });

  test("model without lifecycle shows 'none'", () => {
    const model = AssetModelSchema.parse({
      schema_version: "2",
      model: { name: "test-vessel", description: "Minimal vessel" },
      members: {
        level: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "%",
          generator: { type: "noise", center: 65, stddev: 1.5 },
        },
      },
    });
    const raw = formatModelInspect(model, "/tmp/test-vessel.asset.yaml", "test");
    const output = stripAnsi(raw);

    expect(output).toContain("test-vessel");
    expect(output).toContain("Methods: none");
    expect(output).toContain("Lifecycle: none");
  });
});

describe("miravo models", () => {
  test("models inspect nonexistent model sets exit code 1", async () => {
    await runCliCommand(["models", "inspect", "nonexistent-model"]);
    expect(process.exitCode).toBe(1);
  });
});
