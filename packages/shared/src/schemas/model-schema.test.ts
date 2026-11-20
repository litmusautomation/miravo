import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import { AssetModelSchema } from "./model-schema.ts";
import {
  correlatedGenerator,
  correlatedMember,
  currentPhaseAMember,
  firstOrderLagMember,
  SPEED_FEEDBACK_MEMBER,
  sineMember,
  speedSetpointMember,
  validationModel,
  validMotorModelBase,
  wrapAtModel,
} from "./model-schema-test-fixtures.ts";

function assertParseFailsWith(
  result: z.ZodSafeParseResult<unknown>,
  ...substrings: string[]
): void {
  expect(result.success).toBe(false);
  if (!result.success && result.error) {
    const msg = result.error.issues.map((i) => i.message).join(" ");
    for (const sub of substrings) expect(msg).toContain(sub);
  }
}

function assertParseFailsWithPath(result: z.ZodSafeParseResult<unknown>, pathSub: string): void {
  expect(result.success).toBe(false);
  if (!result.success && result.error) {
    const issue = result.error.issues.find((i) => i.path?.includes(pathSub));
    expect(issue).toBeDefined();
  }
}

const validMotorModel = {
  ...validMotorModelBase,
  members: {
    speed_setpoint: speedSetpointMember([0, 1750, 1750, 0]),
    speed_feedback: SPEED_FEEDBACK_MEMBER,
    current_phase_a: currentPhaseAMember([
      { weight: 0.002, input: { member: "speed_feedback" } },
      { weight: 1.0, input: { generator: { type: "noise", center: 0, stddev: 0.12 } } },
    ]),
    vibration_velocity: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      unit: "mm/s",
      generator: {
        type: "health-dependent",
        stages: {
          healthy: {
            type: "mean-reverting-noise",
            mean: 1.2,
            tau: 120,
            sigma: 0.15,
            min: 0,
            max: 6,
          },
          degraded: {
            type: "mean-reverting-noise",
            mean: 2.4,
            tau: 90,
            sigma: 0.3,
            min: 0,
            max: 10,
          },
        },
      },
    },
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
        effects: {
          vibration_velocity: { multiplier: 1.3 },
        },
      },
    ],
  },
  faults: [
    {
      name: "rotor_imbalance",
      trigger: { rate_per_hour: 7.2 },
      effects: {
        vibration_velocity: { offset: 1.2, duration_s: 300 },
        current_phase_a: { offset: 1.5, duration_s: 300 },
      },
    },
  ],
};

describe("TwinModelSchema", () => {
  test("valid model parses successfully", () => {
    const result = AssetModelSchema.safeParse(validMotorModel);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schema_version).toBe("2");
      expect(result.data.model.name).toBe("ac-induction-motor");
      expect(Object.keys(result.data.members)).toHaveLength(5);
    }
  });

  test("missing schema_version is rejected", () => {
    const { schema_version: _, ...noVersion } = validMotorModel;
    const result = AssetModelSchema.safeParse(noVersion);
    expect(result.success).toBe(false);
  });

  test("wrong schema_version is rejected", () => {
    const result = AssetModelSchema.safeParse({
      ...validMotorModel,
      schema_version: "1",
    });
    expect(result.success).toBe(false);
  });

  test("input.member referencing later member is rejected", () => {
    const model = validationModel({
      temp: firstOrderLagMember("pressure"),
      pressure: sineMember(50, 10, 60),
    });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "defined later", "pressure");
  });

  test("input.previous_member referencing later member is accepted", () => {
    const model = validationModel({
      delayed_temp: {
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
      pressure: sineMember(50, 10, 60),
    });
    expect(AssetModelSchema.safeParse(model).success).toBe(true);
  });

  test("input.member referencing nonexistent member is rejected", () => {
    const model = validationModel({ temp: firstOrderLagMember("ghost") });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "ghost", "not defined");
  });

  test("input.previous_member referencing nonexistent member is rejected", () => {
    const model = validationModel({
      delayed_temp: {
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
    });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "ghost", "not defined");
  });

  test("correlated generator source referencing later member is rejected", () => {
    const model = validationModel({
      derived: correlatedMember("base_tag", 1.5, 0),
      base_tag: sineMember(50, 10, 60),
    });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "defined later", "base_tag");
  });

  test("correlated generator source referencing nonexistent member is rejected", () => {
    const model = validationModel({ derived: correlatedMember("no_such_member", 2, 0) });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "no_such_member", "not defined");
  });

  test("correlated inside health-dependent stage: source dependency validated", () => {
    const model = validationModel({
      derived: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: {
          type: "health-dependent",
          stages: { healthy: correlatedGenerator("nonexistent", 1, 0) },
        },
      },
    });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "nonexistent");
  });

  test("$param.X referencing nonexistent parameter is rejected", () => {
    const model = {
      schema_version: "2",
      model: { name: "test-model" },
      members: {
        current: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "weighted-sum",
            bias: "$param.missing_param",
            terms: [
              {
                weight: 1,
                input: { generator: { type: "noise", center: 0, stddev: 1 } },
              },
            ],
          },
        },
      },
    };
    assertParseFailsWith(AssetModelSchema.safeParse(model), "missing_param");
  });

  test("lifecycle effect referencing nonexistent member is rejected", () => {
    const model = {
      ...validationModel({ temp: sineMember(50, 10, 60) }),
      lifecycle: {
        stages: [
          {
            name: "degraded",
            duration_hours: [100, 200],
            effects: { ghost_member: { multiplier: 1.5 } },
          },
        ],
      },
    };
    assertParseFailsWith(AssetModelSchema.safeParse(model), "ghost_member");
  });

  test("lifecycle hours_member with a parameter initial_value is rejected", () => {
    const model = {
      ...validationModel({
        running: { kind: "variable", data_type: "Boolean", access: "read" },
        runtime_hours: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "integrator",
            initial_value: "$param.start_hours",
            gain: 1,
            input: { member: "running" },
          },
        },
      }),
      parameters: { start_hours: { type: "float", default: 0 } },
      lifecycle: {
        stages: [{ name: "healthy", duration_hours: [100, 200], effects: {} }],
        hours_member: "runtime_hours",
      },
    };
    assertParseFailsWith(AssetModelSchema.safeParse(model), "needs a numeric initial_value");
  });

  test("fault effect referencing nonexistent member is rejected", () => {
    const model = {
      ...validationModel({ temp: sineMember(50, 10, 60) }),
      faults: [
        {
          name: "overtemp",
          trigger: { rate_per_hour: 36 },
          effects: { no_such_member: { offset: 10, duration_s: 100 } },
        },
      ],
    };
    assertParseFailsWith(AssetModelSchema.safeParse(model), "no_such_member");
  });

  test("property member with generator is rejected (strict schema)", () => {
    const model = validationModel({
      serial: {
        kind: "property",
        data_type: "String",
        access: "read",
        default: "SN-001",
        generator: { type: "sine", center: 0, amplitude: 1, period: 10 },
      },
    });
    expect(AssetModelSchema.safeParse(model).success).toBe(false);
  });

  test("Boolean member with a numeric generator is rejected with the threshold fix", () => {
    const model = validationModel({
      circulating: {
        kind: "variable",
        data_type: "Boolean",
        access: "read",
        generator: { type: "expression", expression: "1" },
      },
    });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "is Boolean", "type: threshold");
  });

  test("variable member without generator or default is accepted", () => {
    const model = validationModel({
      writable_setpoint: {
        kind: "variable",
        data_type: "Double",
        access: "readwrite",
        unit: "rpm",
      },
    });
    expect(AssetModelSchema.safeParse(model).success).toBe(true);
  });

  test("empty members map is rejected", () => {
    expect(AssetModelSchema.safeParse(validationModel({})).success).toBe(false);
  });

  test("reserved env member names are rejected", () => {
    for (const reserved of ["enterprise", "site", "area", "line", "asset", "prefix"] as const) {
      const model = validationModel({
        [reserved]: { kind: "property", data_type: "String", access: "read", default: "x" },
      });
      assertParseFailsWith(
        AssetModelSchema.safeParse(model),
        "Member names cannot use reserved env keys: enterprise/site/area/line/asset/prefix",
      );
    }
  });

  test("property default with $param.X referencing nonexistent parameter is rejected", () => {
    const model = validationModel({
      rated_power: {
        kind: "property",
        data_type: "Double",
        access: "read",
        default: "$param.nonexistent",
      },
    });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "nonexistent");
  });

  test("property default with valid $param.X is accepted", () => {
    const model = {
      ...validationModel({
        rated_power: {
          kind: "property",
          data_type: "Double",
          access: "read",
          default: "$param.rated_power_kw",
        },
      }),
      parameters: { rated_power_kw: { type: "float", default: 7.5 } },
    };
    expect(AssetModelSchema.safeParse(model).success).toBe(true);
  });

  test("member referencing itself is rejected", () => {
    const model = validationModel({ self_ref: firstOrderLagMember("self_ref") });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "defined later");
  });

  test("member previous_member self-reference is accepted", () => {
    const model = validationModel({
      self_ref: {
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
          input: { previous_member: "self_ref" },
        },
      },
    });
    expect(AssetModelSchema.safeParse(model).success).toBe(true);
  });

  test("input.param reference inside generator is validated", () => {
    const model = {
      schema_version: "2",
      model: { name: "test-model" },
      parameters: {
        threshold: { type: "float", default: 50 },
      },
      members: {
        value: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "sine", center: 50, amplitude: 10, period: 60 },
        },
        relay: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "hysteresis-relay",
            on_threshold: "$param.threshold",
            off_threshold: "$param.nonexistent",
            input: { member: "value" },
          },
        },
      },
    };
    assertParseFailsWith(AssetModelSchema.safeParse(model), "nonexistent");
  });

  test("weighted-sum term input.member is validated", () => {
    const model = validationModel({
      tag: sineMember(0, 1, 10),
      combined: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: {
          type: "weighted-sum",
          bias: 0,
          terms: [
            { weight: 1, input: { member: "tag" } },
            { weight: 1, input: { member: "no_such" } },
          ],
        },
      },
    });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "no_such");
  });

  test("preserves member insertion order", () => {
    const result = AssetModelSchema.safeParse(validMotorModel);
    expect(result.success).toBe(true);
    if (result.success) {
      const names = Object.keys(result.data.members);
      expect(names).toEqual([
        "speed_setpoint",
        "speed_feedback",
        "current_phase_a",
        "vibration_velocity",
        "serial_number",
      ]);
    }
  });

  test("rejects integrator wrap=true with non-positive wrap_at", () => {
    assertParseFailsWithPath(AssetModelSchema.safeParse(wrapAtModel("bad-wrap", 0)), "wrap_at");
  });

  test("accepts integrator wrap=true with positive wrap_at", () => {
    expect(AssetModelSchema.safeParse(wrapAtModel("good-wrap", 360)).success).toBe(true);
  });

  test("rejects integrator wrap_at=0 nested inside weighted-sum input", () => {
    const model = validationModel({
      source: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: { type: "noise", center: 0, stddev: 1 },
      },
      combined: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: {
          type: "weighted-sum",
          terms: [
            {
              weight: 1,
              input: {
                generator: {
                  type: "integrator",
                  wrap: true,
                  wrap_at: 0,
                  input: { member: "source" },
                },
              },
            },
          ],
        },
      },
    });
    assertParseFailsWithPath(AssetModelSchema.safeParse(model), "wrap_at");
  });

  test("rejects eu_range with min > max", () => {
    const model = validationModel({ temp: { ...sineMember(50, 10, 60), eu_range: [100, 0] } });
    assertParseFailsWith(AssetModelSchema.safeParse(model), "eu_range");
  });

  test("rejects lifecycle effect targeting a property member", () => {
    const model = {
      ...validationModel({
        serial: { kind: "property", data_type: "String", access: "read", default: "SN-001" },
      }),
      lifecycle: {
        stages: [
          {
            name: "degraded",
            duration_hours: [100, 200],
            effects: { serial: { multiplier: 1.5 } },
          },
        ],
      },
    };
    assertParseFailsWith(AssetModelSchema.safeParse(model), "property");
  });

  test("rejects fault effect targeting a property member", () => {
    const model = {
      ...validationModel({
        serial: { kind: "property", data_type: "String", access: "read", default: "SN-001" },
      }),
      faults: [
        {
          name: "break",
          trigger: { rate_per_hour: 36 },
          effects: { serial: { offset: 1, duration_s: 10 } },
        },
      ],
    };
    assertParseFailsWith(AssetModelSchema.safeParse(model), "property");
  });

  test("accepts executable method runtime metadata", () => {
    const model = {
      schema_version: "2",
      model: { name: "method-runtime-test" },
      parameters: {
        target_rpm: { type: "float", default: 1500, unit: "rpm" },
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
      },
      methods: {
        Start: {
          runtime: {
            type: "set-members",
            writes: [{ member: "run_command", value: true }],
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
        },
        TuneDefault: {
          input_arguments: {
            speed_rpm: { data_type: "Double", unit: "rpm" },
          },
          runtime: {
            type: "set-parameters",
            writes: [{ parameter: "target_rpm", argument: "speed_rpm" }],
          },
        },
        ResetFault: {
          runtime: { type: "clear-faults" },
        },
      },
    };

    expect(AssetModelSchema.safeParse(model).success).toBe(true);
  });

  test("rejects executable method using non-integer argument data_type for int parameter writes", () => {
    const model = {
      schema_version: "2",
      model: { name: "bad-int-method-argument" },
      parameters: {
        retry_limit: { type: "int", default: 3 },
      },
      members: {
        run_command: {
          kind: "variable",
          data_type: "Boolean",
          access: "readwrite",
          default: true,
        },
      },
      methods: {
        TuneRetries: {
          input_arguments: {
            retry_limit_value: { data_type: "Double" },
          },
          runtime: {
            type: "set-parameters",
            writes: [{ parameter: "retry_limit", argument: "retry_limit_value" }],
          },
        },
      },
    };

    assertParseFailsWith(
      AssetModelSchema.safeParse(model),
      'type "int". Fix: use Int32, UInt16, or UInt32',
    );
  });

  test("rejects executable method targeting a read-only member", () => {
    const model = {
      schema_version: "2",
      model: { name: "bad-method-target" },
      members: {
        status: {
          kind: "variable",
          data_type: "String",
          access: "read",
          default: "idle",
        },
      },
      methods: {
        Start: {
          runtime: {
            type: "set-members",
            writes: [{ member: "status", value: "running" }],
          },
        },
      },
    };

    assertParseFailsWith(AssetModelSchema.safeParse(model), "not writable");
  });

  test("rejects variable member with unknown field (strict schema)", () => {
    const result = AssetModelSchema.safeParse({
      schema_version: "2",
      model: { name: "strict-test" },
      members: {
        temp: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          genertor: { type: "sine", center: 50, amplitude: 10, period: 60 },
        },
      },
    });
    expect(result.success).toBe(false);
  });
});

describe("AssetModelSchema input ports", () => {
  const portReader = (port: string) => ({
    kind: "variable",
    data_type: "Double",
    access: "read",
    generator: {
      type: "weighted-sum",
      bias: 0,
      terms: [{ weight: 1, input: { port } }],
    },
  });
  const modelWith = (extra: Record<string, unknown>, members: Record<string, unknown>) => ({
    ...validationModel(members),
    ...extra,
  });

  test("a declared port read through weighted-sum and a nested generator input parses", () => {
    const nested = {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "first-order-lag",
        tau: 10,
        input: { generator: { type: "transport-delay", delay: 5, input: { port: "feed" } } },
      },
    };
    const result = AssetModelSchema.safeParse(
      modelWith(
        { inputs: { feed: { default: 7, unit: "degC" } } },
        { a: portReader("feed"), b: nested },
      ),
    );
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.inputs?.["feed"]).toEqual({ default: 7, unit: "degC" });
  });

  test.each([
    ["an undeclared port", { inputs: { other: { default: 0 } } }, "feed", '"feed" is not declared'],
    ["no inputs section", {}, "feed", "Declare it under inputs"],
  ])("reading %s is rejected at the generator path", (_name, extra, port, message) => {
    const result = AssetModelSchema.safeParse(modelWith(extra, { a: portReader(port) }));
    assertParseFailsWith(result, message);
    assertParseFailsWithPath(result, "port");
  });

  test.each([
    ["member", { inputs: { rpm: { default: 0 } } }, { rpm: sineMember(1, 1, 60) }],
    [
      "parameter",
      { inputs: { gain: { default: 0 } }, parameters: { gain: { type: "float", default: 1 } } },
      { rpm: sineMember(1, 1, 60) },
    ],
  ])("a port named like a %s is rejected", (kind, extra, members) => {
    const result = AssetModelSchema.safeParse(modelWith(extra, members));
    assertParseFailsWith(result, `same name as a ${kind}`);
  });

  test.each([
    ["non-numeric default", { feed: { default: "hot" } }],
    ["unknown key", { feed: { default: 1, min: 0 } }],
    ["bad port name", { "bad name": { default: 1 } }],
  ])("a port with %s is rejected", (_name, inputs) => {
    const result = AssetModelSchema.safeParse(modelWith({ inputs }, { rpm: sineMember(1, 1, 60) }));
    expect(result.success).toBe(false);
  });
});

describe("unbounded generator limits", () => {
  test.each([
    ["second-order", { natural_freq_hz: 1, damping_ratio: 0.7, input: { member: "rpm" } }],
    ["expression", { expression: "rpm * 2" }],
    ["weighted-sum", { terms: [{ weight: 1, input: { member: "rpm" } }] }],
  ])("%s accepts infinite min and max", (type, fields) => {
    const result = AssetModelSchema.safeParse(
      validationModel({
        rpm: sineMember(1, 1, 60),
        out: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type, ...fields, min: -Infinity, max: Infinity },
        },
      }),
    );
    expect(result.success).toBe(true);
  });
});
