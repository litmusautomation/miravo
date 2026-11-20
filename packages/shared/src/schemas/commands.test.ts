import { describe, expect, test } from "bun:test";
import { EngineCommandSchema } from "./commands.ts";

describe("EngineCommandSchema", () => {
  test("setMember accepts finite scalars and rejects invalid wire values", () => {
    const command = { type: "setMember", assetId: "pump-001", member: "command" } as const;
    for (const value of [0, -1.5, "manual", false]) {
      const result = EngineCommandSchema.parse({ ...command, value });
      expect(result).toEqual({ ...command, value });
    }
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, null, {}, []]) {
      expect(EngineCommandSchema.safeParse({ ...command, value }).success).toBe(false);
    }
  });
  test.each([
    ["spawn with zero count", { type: "spawn", model: "pump", count: 0 }],
    [
      "setParameter with a non-finite value",
      {
        type: "setParameter",
        assetId: "pump-001",
        parameter: "rated_rpm",
        value: Number.POSITIVE_INFINITY,
      },
    ],
    ["setSpeed with a zero multiplier", { type: "setSpeed", multiplier: 0 }],
    ["setSpeed with a negative multiplier", { type: "setSpeed", multiplier: -1 }],
    ["an unknown command type", { type: "explode" }],
    [
      "spawn with an invalid protocol scope",
      { type: "spawn", model: "pump", count: 1, protocolScope: ["http"] },
    ],
    [
      "spawn with an invalid naming override",
      { type: "spawn", model: "pump", count: 1, assetPrefix: "acme/line-a" },
    ],
  ])("rejects %s", (_name, command) => {
    expect(EngineCommandSchema.safeParse(command).success).toBe(false);
  });

  test("accepts spawn naming overrides and template load and unload by identity", () => {
    expect(
      EngineCommandSchema.safeParse({
        type: "spawn",
        model: "pump",
        count: 1,
        assetName: "line-a-pump-001",
      }).success,
    ).toBe(true);

    expect(
      EngineCommandSchema.safeParse({ type: "loadTemplate", templatePath: "smart-factory" })
        .success,
    ).toBe(true);
    expect(
      EngineCommandSchema.safeParse({ type: "unloadTemplate", templateId: "smart-factory" })
        .success,
    ).toBe(true);
    expect(EngineCommandSchema.safeParse({ type: "unloadTemplate" }).success).toBe(false);
    expect(
      EngineCommandSchema.safeParse({ type: "unloadTemplateRun", templateRunId: 1 }).success,
    ).toBe(false);
  });

  test("accepts protocol-scoped spawn commands", () => {
    const result = EngineCommandSchema.safeParse({
      type: "spawn",
      model: "pump",
      count: 1,
      protocolScope: ["mqtt", "opcua"],
    });

    expect(result.success).toBe(true);
  });

  test("accepts spawn dryRun and rejects a non-boolean one", () => {
    const base = { type: "spawn", model: "pump", count: 1 };
    const ok = EngineCommandSchema.safeParse({ ...base, dryRun: true });
    expect(ok.success && ok.data.type === "spawn" && ok.data.dryRun).toBe(true);
    expect(EngineCommandSchema.safeParse({ ...base, dryRun: "yes" }).success).toBe(false);
  });
});
