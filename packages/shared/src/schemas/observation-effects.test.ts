import { describe, expect, test } from "bun:test";
import { AssetModelSchema } from "./model-schema.ts";
import { sineMember, validationModel } from "./model-schema-test-fixtures.ts";

function modelWith(
  effects: readonly Record<string, unknown>[],
  euRange: readonly [number, number] | null = [0, 100],
) {
  return validationModel({
    temp: {
      ...sineMember(50, 10, 60),
      ...(euRange ? { eu_range: euRange } : {}),
      observation_effects: effects,
    },
  });
}

function messages(model: unknown): string {
  const result = AssetModelSchema.safeParse(model);
  return result.success ? "" : result.error.issues.map((i) => i.message).join(" | ");
}

describe("observation effect validation", () => {
  test("accepts quantize, deadband and stuck in stage order", () => {
    const result = AssetModelSchema.safeParse(
      modelWith([
        { type: "white_noise", strength: 0.01 },
        { type: "quantize", bits: 12 },
        { type: "deadband", percent: 0.5 },
        { type: "stuck", probability: 0.001, duration_s: [60, 300] },
      ]),
    );

    expect(result.success).toBe(true);
    const effects = result.success ? result.data.members["temp"] : undefined;
    expect(
      effects && "observation_effects" in effects ? effects.observation_effects?.[3] : null,
    ).toEqual({
      type: "stuck",
      probability: 0.001,
      duration_s: [60, 300],
      quality: "good",
    });
  });

  test("quantize bits without eu_range is rejected with a fix", () => {
    const msg = messages(modelWith([{ type: "quantize", bits: 12 }], null));

    expect(msg).toContain("quantize uses bits but has no eu_range");
    expect(msg).toContain("Fix:");
  });

  test("quantize with both or neither of resolution/bits is rejected", () => {
    expect(messages(modelWith([{ type: "quantize", bits: 12, resolution: 0.1 }]))).toContain(
      "exactly one of resolution or bits",
    );
    expect(messages(modelWith([{ type: "quantize" }]))).toContain(
      "exactly one of resolution or bits",
    );
  });

  test("quantize bits outside 8..24 is rejected", () => {
    expect(messages(modelWith([{ type: "quantize", bits: 7 }]))).not.toBe("");
    expect(messages(modelWith([{ type: "quantize", bits: 25 }]))).not.toBe("");
  });

  test("deadband with both or neither of absolute/percent is rejected", () => {
    expect(messages(modelWith([{ type: "deadband", absolute: 1, percent: 1 }]))).toContain(
      "exactly one of absolute or percent",
    );
    expect(messages(modelWith([{ type: "deadband" }]))).toContain(
      "exactly one of absolute or percent",
    );
  });

  test("deadband percent without eu_range is rejected", () => {
    expect(messages(modelWith([{ type: "deadband", percent: 1 }], null))).toContain(
      "deadband uses percent but has no eu_range",
    );
  });

  test("stuck with min > max duration is rejected", () => {
    expect(
      messages(modelWith([{ type: "stuck", probability: 0.1, duration_s: [300, 60] }])),
    ).toContain("min > max");
  });

  test("quantize declared before an additive effect is rejected", () => {
    const msg = messages(
      modelWith([
        { type: "quantize", bits: 12 },
        { type: "white_noise", strength: 0.01 },
      ]),
    );

    expect(msg).toContain('declares "white_noise" after "quantize"');
  });

  test("deadband declared before quantize is rejected", () => {
    const msg = messages(
      modelWith([
        { type: "deadband", absolute: 1 },
        { type: "quantize", bits: 12 },
      ]),
    );

    expect(msg).toContain('declares "quantize" after "deadband"');
  });

  test("fault effects accept quality uncertain|bad and reject other values", () => {
    const withFault = (quality: string) => ({
      ...validationModel({ temp: sineMember(50, 10, 60) }),
      faults: [
        {
          name: "sensor_failure",
          trigger: { rate_per_hour: 1 },
          effects: { temp: { multiplier: 0, quality } },
        },
      ],
    });
    expect(AssetModelSchema.safeParse(withFault("bad")).success).toBe(true);
    expect(AssetModelSchema.safeParse(withFault("uncertain")).success).toBe(true);
    expect(AssetModelSchema.safeParse(withFault("good")).success).toBe(false);
  });
});
