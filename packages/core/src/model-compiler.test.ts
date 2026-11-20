import { describe, expect, test } from "bun:test";
import type { AssetModel } from "@miravo/shared";
import { AssetModelSchema } from "@miravo/shared";
import {
  currentPhaseAMember,
  firstOrderLagMember,
  SPEED_FEEDBACK_MEMBER,
  sineMember,
  speedSetpointMember,
  validationModel,
  validMotorModelBase,
} from "../../shared/src/schemas/model-schema-test-fixtures.ts";
import { compileModel, ModelCompilationError } from "./model-compiler.ts";

function parseModel(raw: Record<string, unknown>): AssetModel {
  return AssetModelSchema.parse(raw);
}

const validMotorModel = parseModel({
  ...validMotorModelBase,
  members: {
    speed_setpoint: speedSetpointMember([0, 1750]),
    speed_feedback: SPEED_FEEDBACK_MEMBER,
    load_factor: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      unit: "pu",
      generator: {
        type: "mean-reverting-noise",
        mean: 0.72,
        tau: 180,
        sigma: 0.08,
        initial_value: 0.7,
        min: 0.2,
        max: 1.1,
      },
    },
    current_phase_a: currentPhaseAMember([
      { weight: 0.002, input: { member: "speed_feedback" } },
      { weight: 3.0, input: { member: "load_factor" } },
      { weight: 1.0, input: { generator: { type: "noise", center: 0, stddev: 0.12 } } },
    ]),
    serial_number: {
      kind: "property",
      data_type: "String",
      access: "read",
      default: "MTR-XXXX",
    },
  },
  lifecycle: {
    stages: [
      { name: "healthy", duration_hours: [8000, 12000], effects: {} },
      {
        name: "degraded",
        duration_hours: [1500, 3000],
        effects: { current_phase_a: { multiplier: 1.1 } },
      },
    ],
  },
  faults: [
    {
      name: "rotor_imbalance",
      trigger: { rate_per_hour: 7.2 },
      effects: { current_phase_a: { offset: 1.5, duration_s: 300 } },
    },
  ],
});

describe("compileModel", () => {
  test("evaluableMembers has correct count (only variable members with generators)", () => {
    const compiled = compileModel(validMotorModel);
    expect(compiled.evaluableMembers).toHaveLength(4);
    expect(compiled.evaluableMembers.map((m) => m.name)).toEqual([
      "speed_setpoint",
      "speed_feedback",
      "load_factor",
      "current_phase_a",
    ]);
  });

  test("member order matches declared order", () => {
    const compiled = compileModel(validMotorModel);
    expect(compiled.members.map((m) => m.name)).toEqual([
      "speed_setpoint",
      "speed_feedback",
      "load_factor",
      "current_phase_a",
      "serial_number",
    ]);
  });

  test("memberDefs contains correct metadata", () => {
    const compiled = compileModel(validMotorModel);
    const setpointDef = compiled.memberDefs.get("speed_setpoint");
    expect(setpointDef?.kind).toBe("variable");
    expect(setpointDef?.dataType).toBe("Double");
    expect(setpointDef?.access).toBe("readwrite");
    expect(setpointDef?.unit).toBe("rpm");

    const serialDef = compiled.memberDefs.get("serial_number");
    expect(serialDef?.kind).toBe("property");
    expect(serialDef?.dataType).toBe("String");
    expect(serialDef?.access).toBe("read");
  });

  test("backward reference: A references later member B (via input.member)", () => {
    const model = {
      ...validationModel({ a: firstOrderLagMember("b"), b: sineMember(0, 1, 10) }),
      model: { name: "cycle-test" },
    } as AssetModel;
    expect(() => compileModel(model)).toThrow(ModelCompilationError);
  });

  test("backward reference: correlated source referencing later member", () => {
    const model = {
      ...validationModel({
        derived: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "correlated", source: "base", factor: 1, offset: 0 },
        },
        base: sineMember(0, 1, 10),
      }),
      model: { name: "correlated-cycle" },
    } as AssetModel;
    expect(() => compileModel(model)).toThrow(ModelCompilationError);
  });

  test("previous_member can reference a later-declared member", () => {
    const model = parseModel({
      ...validationModel({
        delayed_pressure: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "first-order-lag",
            tau: 10,
            initial_value: 0,
            gain: 1,
            bias: 0,
            min: null,
            max: null,
            input: { previous_member: "pressure" },
          },
        },
        pressure: sineMember(0, 1, 10),
      }),
      model: { name: "previous-member-later" },
    });

    const compiled = compileModel(model);
    expect(compiled.evaluableMembers.map((member) => member.name)).toEqual([
      "delayed_pressure",
      "pressure",
    ]);
    expect(compiled.membersByName.get("delayed_pressure")?.generator).toMatchObject({
      type: "first-order-lag",
      input: { previous_member: "pressure" },
    });
  });

  test("previous_member can self-reference", () => {
    const model = parseModel({
      ...validationModel({
        decayed: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "first-order-lag",
            tau: 10,
            initial_value: 0,
            gain: 1,
            bias: 0,
            min: null,
            max: null,
            input: { previous_member: "decayed" },
          },
        },
      }),
      model: { name: "previous-member-self" },
    });

    const compiled = compileModel(model);
    expect(compiled.evaluableMembers.map((member) => member.name)).toEqual(["decayed"]);
    expect(compiled.membersByName.get("decayed")?.generator).toMatchObject({
      type: "first-order-lag",
      input: { previous_member: "decayed" },
    });
  });

  test("expression member references follow the same ordering rules as input.member", () => {
    const expressionMember = (expression: string) => ({
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: { type: "expression", expression },
    });
    const withExpression = (expression: string) =>
      ({
        ...validationModel({ out: expressionMember(expression), later: sineMember(0, 1, 10) }),
        model: { name: "expression-order" },
      }) as AssetModel;

    expect(() => compileModel(withExpression("later * 2"))).toThrow("defined later");
    expect(() => compileModel(withExpression("ghost * 2"))).toThrow("not defined");
    const compiled = compileModel(withExpression("$prev.later * 2"));
    expect(compiled.evaluableMembers.map((member) => member.name)).toEqual(["out", "later"]);
  });

  test("missing member reference throws with fix message", () => {
    const model = {
      ...validationModel({ temp: firstOrderLagMember("nonexistent") }),
      model: { name: "missing-ref" },
    } as AssetModel;
    expect(() => compileModel(model)).toThrow(/nonexistent/);
  });

  test("missing correlated source throws", () => {
    const model: AssetModel = {
      schema_version: "2",
      model: { name: "missing-source" },
      members: {
        derived: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "correlated", source: "ghost", factor: 1, offset: 0 },
        },
      },
    } as AssetModel;

    expect(() => compileModel(model)).toThrow(/ghost/);
  });

  test("missing previous_member reference throws", () => {
    const model = {
      schema_version: "2",
      model: { name: "missing-previous-member" },
      members: {
        delayed: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "first-order-lag",
            tau: 10,
            initial_value: 0,
            gain: 1,
            bias: 0,
            min: null,
            max: null,
            input: { previous_member: "ghost" },
          },
        },
      },
    } as AssetModel;

    expect(() => compileModel(model)).toThrow(/ghost/);
  });

  test("property with $param.X default referencing nonexistent parameter throws", () => {
    const model: AssetModel = {
      schema_version: "2",
      model: { name: "bad-prop" },
      members: {
        rated: {
          kind: "property",
          data_type: "Double",
          access: "read",
          default: "$param.nonexistent",
        },
      },
    } as AssetModel;

    expect(() => compileModel(model)).toThrow(/nonexistent/);
  });

  test("model with only properties and no variable members compiles", () => {
    const model = parseModel({
      schema_version: "2",
      model: { name: "props-only" },
      members: {
        serial: { kind: "property", data_type: "String", access: "read", default: "SN-001" },
        name: { kind: "property", data_type: "String", access: "read", default: "Test" },
      },
    });
    const compiled = compileModel(model);
    expect(compiled.evaluableMembers).toHaveLength(0);
    expect(compiled.memberDefs.size).toBe(2);
    expect(compiled.members).toHaveLength(2);
  });

  test("correlated inside health-dependent stage: source dependency detected", () => {
    const model: AssetModel = {
      schema_version: "2",
      model: { name: "hd-correlated" },
      members: {
        derived: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "health-dependent",
            stages: {
              healthy: { type: "correlated", source: "missing_member", factor: 1, offset: 0 },
            },
          },
        },
      },
    } as AssetModel;

    expect(() => compileModel(model)).toThrow(/missing_member/);
  });

  test("fault condition referencing a String member throws ModelCompilationError", () => {
    const model = {
      schema_version: "2",
      model: { name: "string-condition" },
      members: {
        status: {
          kind: "variable",
          data_type: "String",
          access: "read",
          generator: { type: "step", values: ["running", "stopped"], interval: 60 },
        },
      },
      faults: [
        {
          name: "bad_condition",
          trigger: { rate_per_hour: 1e9, condition: "status > 0" },
          effects: { status: "faulted" },
        },
      ],
    } as unknown as AssetModel;

    expect(() => compileModel(model)).toThrow(ModelCompilationError);
  });

  test("fault condition supports AND across numeric clauses", () => {
    const model = parseModel({
      schema_version: "2",
      model: { name: "and-condition" },
      members: {
        speed_feedback: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "rpm",
          generator: { type: "step", values: [1200], interval: 60 },
        },
        discharge_pressure: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "bar",
          generator: { type: "step", values: [1.8], interval: 60 },
        },
      },
      faults: [
        {
          name: "cavitation",
          trigger: {
            rate_per_hour: 360,
            condition: "speed_feedback > 500 AND discharge_pressure < 2.5",
          },
          effects: { discharge_pressure: { multiplier: 0.9 } },
        },
      ],
    });

    expect(() => compileModel(model)).not.toThrow();
  });

  test("fault condition with unsupported syntax throws ModelCompilationError", () => {
    const model = parseModel({
      schema_version: "2",
      model: { name: "bad-condition-syntax" },
      members: {
        running: {
          kind: "variable",
          data_type: "Boolean",
          access: "read",
          default: true,
        },
        pressure: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "bar",
          generator: { type: "step", values: [2.1], interval: 60 },
        },
      },
      faults: [
        {
          name: "bad_condition",
          trigger: { rate_per_hour: 1e9, condition: "running AND pressure < 2.5" },
          effects: { pressure: { offset: -0.5 } },
        },
      ],
    });

    expect(() => compileModel(model)).toThrow(ModelCompilationError);
  });

  test("fault condition referencing a missing member throws ModelCompilationError", () => {
    const model = parseModel({
      schema_version: "2",
      model: { name: "missing-condition-member" },
      members: {
        speed_feedback: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          unit: "rpm",
          generator: { type: "step", values: [1200], interval: 60 },
        },
      },
      faults: [
        {
          name: "bad_condition",
          trigger: {
            rate_per_hour: 1e9,
            condition: "speed_feedback > 500 AND discharge_pressure < 2.5",
          },
          effects: { speed_feedback: { offset: 10 } },
        },
      ],
    });

    expect(() => compileModel(model)).toThrow(ModelCompilationError);
  });

  test("variable member without generator is not in evaluableMembers", () => {
    const model = parseModel({
      schema_version: "2",
      model: { name: "writable-only" },
      members: {
        setpoint: { kind: "variable", data_type: "Double", access: "readwrite", unit: "rpm" },
        reading: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "sine", center: 0, amplitude: 1, period: 10 },
        },
      },
    });
    const compiled = compileModel(model);
    expect(compiled.evaluableMembers).toHaveLength(1);
    expect(compiled.evaluableMembers[0]?.name).toBe("reading");
    expect(compiled.members).toHaveLength(2);
  });
});
