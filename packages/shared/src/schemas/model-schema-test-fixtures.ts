export function validationModel(members: Record<string, unknown>) {
  return {
    schema_version: "2",
    model: { name: "test-model" },
    members,
  };
}

export function firstOrderLagMember(inputMember: string) {
  return {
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
      input: { member: inputMember },
    },
  };
}

export function sineMember(center: number, amplitude: number, period: number) {
  return {
    kind: "variable",
    data_type: "Double",
    access: "read",
    generator: { type: "sine", center, amplitude, period },
  };
}

export function correlatedMember(source: string, factor: number, offset: number) {
  return {
    kind: "variable",
    data_type: "Double",
    access: "read",
    generator: { type: "correlated", source, factor, offset },
  };
}

export function correlatedGenerator(source: string, factor: number, offset: number) {
  return { type: "correlated" as const, source, factor, offset };
}

export function wrapAtModel(modelName: string, wrapAt: number) {
  return {
    schema_version: "2" as const,
    model: { name: modelName },
    members: {
      source: {
        kind: "variable" as const,
        data_type: "Double" as const,
        access: "read" as const,
        generator: { type: "noise" as const, center: 0, stddev: 1 },
      },
      level: {
        kind: "variable" as const,
        data_type: "Double" as const,
        access: "read" as const,
        generator: {
          type: "integrator" as const,
          wrap: true,
          wrap_at: wrapAt,
          input: { member: "source" },
        },
      },
    },
  };
}

export function speedSetpointMember(values: number[]) {
  return {
    kind: "variable" as const,
    data_type: "Double" as const,
    access: "readwrite" as const,
    unit: "rpm",
    generator: { type: "step" as const, values, interval: 900 },
  };
}

export function currentPhaseAMember(
  terms: Array<{ weight: number; input: { member?: string; generator?: object } }>,
) {
  return {
    kind: "variable" as const,
    data_type: "Double" as const,
    access: "read" as const,
    unit: "A",
    eu_range: [0, 80] as [number, number],
    generator: {
      type: "weighted-sum" as const,
      bias: "$param.rated_current",
      terms,
      min: 0,
      max: 80,
    },
  };
}

export const SPEED_FEEDBACK_MEMBER = {
  kind: "variable" as const,
  data_type: "Double" as const,
  access: "read" as const,
  unit: "rpm",
  eu_range: [0, 1800] as [number, number],
  generator: {
    type: "slew-rate-limiter" as const,
    rate_up: 200,
    rate_down: 320,
    initial_value: 0,
    min: 0,
    max: 1800,
    input: { member: "speed_setpoint" },
  },
};

export const validMotorModelBase = {
  schema_version: "2" as const,
  model: {
    name: "ac-induction-motor",
    description: "Test motor",
    namespace: "urn:miravo:model:motor",
  },
  parameters: {
    rated_rpm: { type: "float" as const, default: 1750, unit: "rpm" },
    rated_current: { type: "float" as const, default: 15, unit: "A" },
  },
};
