import { describe, expect, test } from "bun:test";
import { AssetModelSchema } from "./model-schema.ts";
import { sineMember, validationModel } from "./model-schema-test-fixtures.ts";

const STAGES = [
  { name: "healthy", duration_hours: [10, 20], effects: {} },
  { name: "worn", duration_hours: [10, 20], effects: { temp: { offset: 5 } } },
];

function model(extra: Record<string, unknown>) {
  return { ...validationModel({ temp: sineMember(50, 10, 60) }), ...extra };
}

function messages(result: ReturnType<typeof AssetModelSchema.safeParse>): string {
  return result.success ? "" : result.error.issues.map((issue) => issue.message).join(" | ");
}

describe("fault precursor schema", () => {
  const fault = (precursor: unknown) => ({
    name: "bearing",
    trigger: { rate_per_hour: 1 },
    effects: { temp: { offset: 10, duration_s: 100 } },
    precursor,
  });

  test("accepts multiplier and offset effects with a positive duration", () => {
    const result = AssetModelSchema.safeParse(
      model({
        faults: [fault({ duration_s: 600, effects: { temp: { multiplier: 1.1, offset: 2 } } })],
      }),
    );
    expect(result.success).toBe(true);
  });

  test.each([
    ["zero duration", { duration_s: 0, effects: { temp: { offset: 1 } } }],
    ["no effects", { duration_s: 60, effects: {} }],
    ["fault-only effect keys", { duration_s: 60, effects: { temp: { spike: 2 } } }],
  ])("rejects %s", (_name, precursor) => {
    expect(AssetModelSchema.safeParse(model({ faults: [fault(precursor)] })).success).toBe(false);
  });

  test("rejects a precursor effect on an undefined member", () => {
    const result = AssetModelSchema.safeParse(
      model({ faults: [fault({ duration_s: 60, effects: { ghost: { offset: 1 } } })] }),
    );
    expect(messages(result)).toContain('Fault "bearing" precursor has effect on "ghost"');
  });
});

describe("lifecycle maintenance schema", () => {
  test("accepts interval_hours with a restores_to stage", () => {
    const result = AssetModelSchema.safeParse(
      model({
        lifecycle: { stages: STAGES, maintenance: { interval_hours: 500, restores_to: "healthy" } },
      }),
    );
    expect(result.success).toBe(true);
  });

  test("rejects non-positive interval and unknown restores_to", () => {
    expect(
      AssetModelSchema.safeParse(
        model({ lifecycle: { stages: STAGES, maintenance: { interval_hours: 0 } } }),
      ).success,
    ).toBe(false);
    const result = AssetModelSchema.safeParse(
      model({
        lifecycle: { stages: STAGES, maintenance: { interval_hours: 5, restores_to: "gone" } },
      }),
    );
    expect(messages(result)).toContain('restores_to "gone" is not a lifecycle stage');
  });
});

describe("reset-lifecycle method runtime", () => {
  const withMethod = (
    runtime: unknown,
    extra: Record<string, unknown> = { lifecycle: { stages: STAGES } },
  ) => model({ ...extra, methods: { Maintain: { runtime } } });

  test("accepts the bare form and stage / clear_faults options", () => {
    expect(AssetModelSchema.safeParse(withMethod({ type: "reset-lifecycle" })).success).toBe(true);
    expect(
      AssetModelSchema.safeParse(
        withMethod({ type: "reset-lifecycle", stage: "worn", clear_faults: false }),
      ).success,
    ).toBe(true);
  });

  test("rejects a model without lifecycle and an unknown stage", () => {
    expect(
      messages(AssetModelSchema.safeParse(withMethod({ type: "reset-lifecycle" }, {}))),
    ).toContain("has no lifecycle");
    expect(
      messages(AssetModelSchema.safeParse(withMethod({ type: "reset-lifecycle", stage: "gone" }))),
    ).toContain('stage "gone" is not a lifecycle stage');
  });
});
