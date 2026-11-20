import { describe, expect, test } from "bun:test";
import { AssetModelSchema } from "./model-schema.ts";
import { PersistedAssetSchema } from "./persistence.ts";
import { SettingsSchema } from "./template.ts";

describe("simulated-time configuration", () => {
  test("persisted fault timers retain fractional simulated seconds and a pending manual sample", () => {
    const parsed = PersistedAssetSchema.parse({
      id: "pump-001",
      model: "pump",
      browsePath: ["pump-001"],
      display: { kind: "pump", headline: [] },
      parameters: {},
      lifecycleStage: "healthy",
      operatingHours: 0,
      activeFaults: ["timed"],
      faultState: {
        timed: {
          remaining: 2.25,
          elapsed: 0.25,
          recovering: false,
          recoveryElapsed: 0.5,
          recoverySeconds: 1.5,
          pendingSample: true,
        },
      },
    });
    expect(parsed.faultState["timed"]).toEqual({
      remaining: 2.25,
      elapsed: 0.25,
      recovering: false,
      recoveryElapsed: 0.5,
      recoverySeconds: 1.5,
      pendingSample: true,
    });
  });

  test("substep settings default to one second and sixty evaluations", () => {
    const settings = SettingsSchema.parse({});
    expect(settings.max_step_s).toBe(1);
    expect(settings.max_substeps).toBe(60);
    expect(SettingsSchema.parse({ max_step_s: 0.25, max_substeps: 120 }).max_step_s).toBe(0.25);
  });

  test.each([
    { max_step_s: 0 },
    { max_step_s: -1 },
    { max_step_s: Number.POSITIVE_INFINITY },
    { max_substeps: 0 },
    { max_substeps: 1.5 },
  ])("rejects invalid simulated step settings %j", (settings) => {
    expect(SettingsSchema.safeParse(settings).success).toBe(false);
  });

  test.each(["running", "rpm", "missing"])(
    "running_member must name a Boolean member: %s",
    (runningMember) => {
      const parsed = AssetModelSchema.safeParse({
        schema_version: "2",
        model: { name: "running-test" },
        members: {
          running: { kind: "variable", data_type: "Boolean", access: "readwrite", default: false },
          rpm: { kind: "variable", data_type: "Double", access: "read", default: 0 },
        },
        lifecycle: {
          running_member: runningMember,
          stages: [{ name: "healthy", duration_hours: [1, 1], effects: {} }],
        },
      });
      if (runningMember === "running") {
        expect(parsed.success).toBe(true);
      } else {
        expect(parsed.success).toBe(false);
        if (parsed.success) throw new Error("Expected invalid running_member to be rejected.");
        expect(parsed.error.issues[0]?.path).toEqual(["lifecycle", "running_member"]);
        expect(parsed.error.issues[0]?.message).toContain("Fix:");
      }
    },
  );
});
