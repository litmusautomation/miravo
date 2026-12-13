import { z } from "zod";
import { IDENTIFIER_REGEX } from "../constants.ts";
import { ExpressionSyntaxError, parseExpression } from "../expression.ts";
import { EngineeringUnitSchema } from "./engineering-units.ts";
import { MediumSchema, PortFlowSchema } from "./floor-enums.ts";
import { BoundNumberSchema } from "./infinite-number.ts";
import { paramExpressionProblem } from "./validation-utils.ts";

const IDENTIFIER_MESSAGE =
  "Must be 1-64 chars and contain only letters, numbers, underscores, or hyphens.";

const ParameterTypeSchema = z.enum(["float", "int", "string", "bool"]);

/** Tunable model parameter with type, default value, and optional unit. */
const FloatParameterDefinitionSchema = z.object({
  type: z.literal("float"),
  default: z.number(),
  min: z.number().optional(),
  max: z.number().optional(),
  unit: EngineeringUnitSchema.optional(),
});

const IntParameterDefinitionSchema = z.object({
  type: z.literal("int"),
  default: z.number().int().safe(),
  min: z.number().int().safe().optional(),
  max: z.number().int().safe().optional(),
  unit: EngineeringUnitSchema.optional(),
});

const StringParameterDefinitionSchema = z.object({
  type: z.literal("string"),
  default: z.string(),
  unit: EngineeringUnitSchema.optional(),
});

const BoolParameterDefinitionSchema = z.object({
  type: z.literal("bool"),
  default: z.boolean(),
  unit: EngineeringUnitSchema.optional(),
});

const ParameterDefinitionSchema = z.discriminatedUnion("type", [
  FloatParameterDefinitionSchema,
  IntParameterDefinitionSchema,
  StringParameterDefinitionSchema,
  BoolParameterDefinitionSchema,
]);

/**
 * Numeric input port declared on a model. A template wires it to another
 * asset's member; unbound ports read `default`. Generators read it with
 * `input: { port: name }`.
 */
const InputPortDefinitionSchema = z
  .object({
    default: z.number(),
    unit: EngineeringUnitSchema.optional(),
    description: z.string().optional(),
    /** Marks a physical port: `in` = bound asset -> this asset, `out` = this asset -> bound asset. */
    flow: PortFlowSchema.optional(),
    /** Default medium the port carries; a binding may override it. Needs `flow`. */
    medium: MediumSchema.optional(),
  })
  .strict();

/**
 * Resolves to a numeric value each tick. Dynamic generators use this to
 * reference their input source — another member, a parameter, or an inline
 * nested generator config.
 *
 * - `{ member: "name" }` — reads from context.memberValues (must be defined earlier in members map)
 * - `{ previous_member: "name" }` — reads prior-tick process truth from context.previousProcessValues
 * - `{ param: "name" }` — reads from context.parameters (static per asset)
 * - `{ port: "name" }` — reads a declared input port (cross-asset input; the bound source
 *   member's value from the previous scheduler substep, or the port default when unbound)
 * - `{ generator: { type: ... } }` — evaluates an inline sub-generator each tick
 */
const GeneratorInputSchema = z.union([
  z.object({ member: z.string() }).strict(),
  z.object({ previous_member: z.string() }).strict(),
  z.object({ param: z.string() }).strict(),
  z.object({ port: z.string() }).strict(),
  z.strictObject({
    // biome-ignore lint/suspicious/noExplicitAny: a self-referencing schema cannot name its own inferred type
    generator: z.lazy((): z.ZodType<any> => GeneratorSchema),
  }),
]);

const paramRef = z.string().superRefine((value, ctx) => {
  const problem = paramExpressionProblem(value);
  if (problem !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  }
});
const paramRefOrNumber = z.union([z.number(), paramRef]);
const paramRefOrBound = z.union([BoundNumberSchema, paramRef]);
const paramRefOrFinite = z.union([z.number(), paramRef]);

const DynamicGeneratorBaseFields = {
  initial_value: paramRefOrNumber.default(0),
  gain: paramRefOrNumber.default(1),
  bias: paramRefOrNumber.default(0),
  min: BoundNumberSchema.nullable().default(null),
  max: BoundNumberSchema.nullable().default(null),
  input: GeneratorInputSchema,
} as const;

/** Sinusoidal oscillation: center + amplitude * sin(2*pi*t / period). */
const SineGeneratorSchema = z
  .object({
    type: z.literal("sine"),
    center: paramRefOrNumber,
    amplitude: z.number().positive(),
    period: z.number().positive(),
  })
  .strict();

/** Bounded Brownian motion: value += random(0..step) * direction, clamped to [min, max]. */
const RandomWalkGeneratorSchema = z
  .object({
    type: z.literal("random-walk"),
    min: BoundNumberSchema,
    max: BoundNumberSchema,
    step: z.number().positive(),
  })
  .strict();

/** Gaussian noise: center + N(0, stddev). */
const NoiseGeneratorSchema = z
  .object({
    type: z.literal("noise"),
    center: paramRefOrNumber,
    stddev: z.number().positive(),
  })
  .strict();

/** Cycles through discrete values at fixed intervals: values[floor(t / interval) % len]. */
const StepGeneratorSchema = z
  .object({
    type: z.literal("step"),
    values: z.array(z.number()).min(1),
    interval: z.number().positive(),
  })
  .strict();

/** Function of another member: factor * source^power + offset. Power defaults to 1 (linear). */
const CorrelatedGeneratorSchema = z
  .object({
    type: z.literal("correlated"),
    source: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    factor: paramRefOrFinite,
    offset: paramRefOrFinite,
    /** Exponent applied to source before multiplication. Default 1 (linear). Use 2 for quadratic (affinity laws). Must be a positive integer to avoid NaN from negative sources with fractional exponents. */
    power: z.number().int().positive().optional(),
  })
  .strict();

/** A single state machine transition: from -> to with optional rate_per_hour and condition. */
const TransitionSchema = z
  .object({
    from: z.string(),
    to: z.string(),
    rate_per_hour: z.number().nonnegative().optional(),
    on: z.string().optional(),
  })
  .strict();

/** Finite state machine with probabilistic transitions. Returns current state as string. */
const StateMachineGeneratorObjectSchema = z
  .object({
    type: z.literal("state-machine"),
    states: z.array(z.string()).min(1),
    initial: z.string(),
    transitions: z.array(TransitionSchema).min(1),
  })
  .strict();

function validateStateMachineGenerator(
  generator: z.infer<typeof StateMachineGeneratorObjectSchema>,
  ctx: z.RefinementCtx,
): void {
  const states = new Set(generator.states);

  if (!states.has(generator.initial)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["initial"],
      message: `State machine initial state "${generator.initial}" is not in states. Fix: Set initial to one of: ${generator.states.join(", ")}.`,
    });
  }

  for (let i = 0; i < generator.transitions.length; i++) {
    const transition = generator.transitions[i];
    if (!transition) continue;

    if (!states.has(transition.from)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["transitions", i, "from"],
        message: `State machine transition from "${transition.from}" references a state that is not in states. Fix: Add "${transition.from}" to states or change transition.from to one of: ${generator.states.join(", ")}.`,
      });
    }

    if (!states.has(transition.to)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["transitions", i, "to"],
        message: `State machine transition to "${transition.to}" references a state that is not in states. Fix: Add "${transition.to}" to states or change transition.to to one of: ${generator.states.join(", ")}.`,
      });
    }
  }
}

const StateMachineGeneratorSchema = StateMachineGeneratorObjectSchema.superRefine(
  validateStateMachineGenerator,
);

/**
 * Linear ramp from start_value at a constant rate for a fixed duration, then holds.
 * Pure function of simulation time — no state, no input reference.
 *
 * Formula: if t < start_time → start_value;
 *          if t < start_time + duration → start_value + rate * (t - start_time);
 *          else → start_value + rate * duration (held).
 */
const RampGeneratorSchema = z
  .object({
    type: z.literal("ramp"),
    start_value: z.number().default(0),
    rate: z.number(),
    duration: z.number().nonnegative(),
    start_time: z.number().default(0),
    min: BoundNumberSchema.nullable().default(null),
    max: BoundNumberSchema.nullable().default(null),
  })
  .strict();

/**
 * Ornstein-Uhlenbeck / AR(1) process: stationary, autocorrelated random noise
 * that always reverts to a mean. Fills the gap between white Noise (zero memory)
 * and Random Walk (unbounded variance).
 *
 * Formula: value = mu + alpha * (prev - mu) + sigma * sqrt(1 - alpha^2) * N(0,1)
 *          where alpha = exp(-dt / tau).
 */
const MeanRevertingNoiseGeneratorSchema = z
  .object({
    type: z.literal("mean-reverting-noise"),
    mean: paramRefOrNumber,
    tau: z.number().positive(),
    sigma: z.number().positive(),
    initial_value: z.number().optional(),
    min: BoundNumberSchema.nullable().default(null),
    max: BoundNumberSchema.nullable().default(null),
  })
  .strict();

/**
 * Piecewise linear (or step) interpolation over user-defined (time, value) waypoints.
 * Defines arbitrary non-periodic operating profiles: batch recipes, daily schedules,
 * commissioning sequences.
 *
 * Points must be in strictly ascending time order.
 * If repeat: true, the profile loops with period = last_time - first_time.
 */
const TimeValuePointSchema = z.object({
  time: z.number().nonnegative(),
  value: z.number(),
});

const TimetableGeneratorSchema = z
  .object({
    type: z.literal("timetable"),
    points: z.array(TimeValuePointSchema).min(2),
    repeat: z.boolean().default(false),
    interpolation: z.enum(["linear", "step"]).default("linear"),
  })
  .strict();

/**
 * Periodic waveform shapes: sawtooth, triangle, square, pulse.
 * Covers control-system and valve-cycling patterns beyond sine.
 * Period is validated at runtime against the tick interval (Nyquist check).
 */
const WaveformGeneratorSchema = z
  .object({
    type: z.literal("waveform"),
    shape: z.enum(["sawtooth", "triangle", "square", "pulse"]),
    center: paramRefOrNumber,
    amplitude: z.number().positive(),
    period: z.number().positive(),
    /** Duty cycle for square/pulse shapes (0–1). Ignored for sawtooth/triangle. */
    duty_cycle: z.number().min(0).max(1).default(0.5),
  })
  .strict();

/**
 * Frequency sweep for process-level phenomena (motor run-up/coast-down).
 * Phase is accumulated tick-by-tick to prevent discontinuities.
 * Frequencies validated at runtime against the tick interval (Nyquist check).
 */
const ChirpGeneratorSchema = z
  .object({
    type: z.literal("chirp"),
    center: paramRefOrNumber,
    amplitude: z.number().positive(),
    start_freq_hz: z.number().positive(),
    end_freq_hz: z.number().positive(),
    sweep_duration: z.number().positive(),
    sweep: z.enum(["linear", "exponential"]).default("linear"),
    repeat: z.boolean().default(true),
  })
  .strict();

/**
 * Transient events: water hammer, electrical spikes, mechanical impacts.
 * At rest outputs baseline; on trigger outputs amplitude with optional decay.
 * Either rate_per_hour (random) or interval (periodic), not both.
 */
const ImpulseGeneratorObjectSchema = z
  .object({
    type: z.literal("impulse"),
    baseline: z.number().default(0),
    amplitude: z.number(),
    /** Poisson trigger rate per simulated hour. Mutually exclusive with interval. */
    rate_per_hour: z.number().nonnegative().optional(),
    /** Fixed interval in seconds between triggers. Mutually exclusive with rate_per_hour. */
    interval: z.number().positive().optional(),
    /** Exponential decay factor per simulated second after trigger (0–1). */
    decay: z.number().min(0).max(1).optional(),
    /** Duration in simulated seconds the impulse lasts. */
    duration_s: z.number().positive().default(1),
  })
  .strict();

function validateImpulseGenerator(
  generator: z.infer<typeof ImpulseGeneratorObjectSchema>,
  ctx: z.RefinementCtx,
): void {
  if (generator.rate_per_hour === undefined && generator.interval === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["rate_per_hour"],
      message:
        "Impulse generator requires either rate_per_hour or interval. Fix: Add rate_per_hour: 36 or interval: 60 (simulated seconds between triggers).",
    });
  }

  if (generator.rate_per_hour !== undefined && generator.interval !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["interval"],
      message:
        "Impulse generator cannot have both rate_per_hour and interval. Fix: Remove one: use rate_per_hour for random triggers, or interval for periodic triggers.",
    });
  }
}

const ImpulseGeneratorSchema = ImpulseGeneratorObjectSchema.superRefine(validateImpulseGenerator);

/**
 * Exponential approach (PT1 / single-pole low-pass): output smoothly converges
 * toward the input tag with time constant tau.
 *
 * Uses the exact discrete formula alpha = 1 - exp(-dt/tau) which is unconditionally
 * stable for any tick interval, unlike the naive Euler approximation dt/tau.
 */
const FirstOrderLagGeneratorSchema = z
  .object({
    type: z.literal("first-order-lag"),
    tau: z.number().positive(),
    ...DynamicGeneratorBaseFields,
  })
  .strict();

/**
 * Accumulates the integral of an input rate tag over time.
 * Tank level = integral of net flow. Energy = integral of power.
 *
 * Supports clamping to [min, max] and optional wrap-around (odometer behavior).
 */
const IntegratorGeneratorSchema = z
  .object({
    type: z.literal("integrator"),
    initial_value: paramRefOrNumber.default(0),
    gain: paramRefOrNumber.default(1),
    bias_rate: z.number().default(0),
    min: BoundNumberSchema.default(-Infinity),
    max: BoundNumberSchema.default(Infinity),
    wrap: z.boolean().default(false),
    wrap_at: BoundNumberSchema.nullable().default(null),
    input: GeneratorInputSchema,
  })
  .strict();

/**
 * Pure dead-time delay: output(t) = input(t - delay).
 * Uses a ring buffer of past values with linear interpolation or zero-order hold.
 */
const TransportDelayGeneratorSchema = z
  .object({
    type: z.literal("transport-delay"),
    delay: z.union([z.number().nonnegative(), paramRef]),
    /** Output before the delay elapses. Omit to hold the first input value. */
    initial_value: z.number().optional(),
    interpolation: z.enum(["linear", "zoh"]).default("linear"),
    input: GeneratorInputSchema,
  })
  .strict();

/**
 * Limits the rate of change of an input tag. Output tracks input but can't
 * change faster than the configured rising/falling rates.
 * Models actuator travel speed, VFD acceleration limits, bounded physical motion.
 */
const SlewRateLimiterGeneratorSchema = z
  .object({
    type: z.literal("slew-rate-limiter"),
    rate_up: z.number().positive(),
    rate_down: z.number().positive().optional(),
    initial_value: paramRefOrNumber.default(0),
    min: BoundNumberSchema.nullable().default(null),
    max: BoundNumberSchema.nullable().default(null),
    input: GeneratorInputSchema,
  })
  .strict();

/**
 * Second-order underdamped/overdamped response: tracks input with overshoot and
 * decaying oscillation (underdamped) or smooth approach (overdamped/critically damped).
 *
 * Uses semi-implicit Euler state-space integration with position (y) and velocity (v).
 * damping_ratio < 1 = underdamped (rings), = 1 = critically damped, > 1 = overdamped.
 */
const SecondOrderGeneratorSchema = z
  .object({
    type: z.literal("second-order"),
    natural_freq_hz: z.number().positive(),
    damping_ratio: z.number().positive(),
    initial_velocity: z.number().default(0),
    ...DynamicGeneratorBaseFields,
    min: paramRefOrBound.nullable().default(null),
    max: paramRefOrBound.nullable().default(null),
  })
  .strict();

/**
 * Two-threshold switching with hysteresis gap. Output is ON when input crosses
 * on_threshold, OFF when it crosses off_threshold. Prevents chattering.
 *
 * mode "rising" (default): ON when input >= on_threshold, OFF when input <= off_threshold.
 * mode "falling": ON when input <= on_threshold, OFF when input >= off_threshold.
 */
const HysteresisRelayGeneratorSchema = z
  .object({
    type: z.literal("hysteresis-relay"),
    on_threshold: paramRefOrNumber,
    off_threshold: paramRefOrNumber,
    output_on: z.union([z.number(), z.string()]).default(1),
    output_off: z.union([z.number(), z.string()]).default(0),
    initial_state: z.enum(["on", "off"]).default("off"),
    mode: z.enum(["rising", "falling"]).default("rising"),
    input: GeneratorInputSchema,
  })
  .strict();

/**
 * Linear combination of multiple sub-generators or member references:
 * value = bias + sum(weight_i * input_i).
 *
 * Compositional primitive for building multi-component tags without an
 * expression engine.
 */
const WeightedSumTermSchema = z.object({
  weight: paramRefOrNumber.default(1),
  input: GeneratorInputSchema,
});

const WeightedSumGeneratorSchema = z
  .object({
    type: z.literal("weighted-sum"),
    bias: paramRefOrNumber.default(0),
    terms: z.array(WeightedSumTermSchema).min(1),
    min: paramRefOrBound.nullable().default(null),
    max: paramRefOrBound.nullable().default(null),
  })
  .strict();

/**
 * Arithmetic expression over members, previous-tick members, parameters and input ports:
 * `max(0, $param.design_load_kw * (18 - outdoor_temperature) / 30)`. Parsed once at load.
 * Bare names are current-tick members, `$prev.X` previous-tick, `$param.X` parameters, `$port.X` ports.
 */
const ExpressionGeneratorSchema = z
  .object({
    type: z.literal("expression"),
    expression: z.string().min(1),
    min: paramRefOrBound.nullable().default(null),
    max: paramRefOrBound.nullable().default(null),
  })
  .strict();

function validateExpressionGenerator(
  generator: z.infer<typeof ExpressionGeneratorSchema>,
  ctx: z.RefinementCtx,
): void {
  try {
    parseExpression(generator.expression);
  } catch (error) {
    if (!(error instanceof ExpressionSyntaxError)) throw error;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["expression"],
      message: `${error.message} Fix: ${error.fix}`,
    });
  }
}

/**
 * Passes an input through when a Boolean member is true, otherwise returns a
 * configured fallback value. This is the minimal state gate needed to make
 * run/stop commands affect downstream process tags without adapter logic.
 */
const GateGeneratorSchema = z
  .object({
    type: z.literal("gate"),
    enabled_member: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    input: GeneratorInputSchema,
    disabled_value: z.union([z.number(), z.string(), z.boolean()]),
  })
  .strict();

const LeafGeneratorSchema = z
  .discriminatedUnion("type", [
    SineGeneratorSchema,
    RandomWalkGeneratorSchema,
    NoiseGeneratorSchema,
    StepGeneratorSchema,
    CorrelatedGeneratorSchema,
    StateMachineGeneratorObjectSchema,
    RampGeneratorSchema,
    MeanRevertingNoiseGeneratorSchema,
    TimetableGeneratorSchema,
    WaveformGeneratorSchema,
    ChirpGeneratorSchema,
    ImpulseGeneratorObjectSchema,
  ])
  .superRefine((generator, ctx) => {
    if (generator.type === "state-machine") {
      validateStateMachineGenerator(generator, ctx);
    }
    if (generator.type === "impulse") {
      validateImpulseGenerator(generator, ctx);
    }
  });

/** Routes to different sub-generators based on lifecycle stage. Stages map to leaf generators. */
const HealthDependentGeneratorSchema = z
  .object({
    type: z.literal("health-dependent"),
    stages: z.record(z.string(), LeafGeneratorSchema),
  })
  .strict();

/** Full discriminated union of all generator types. Used as lazy ref target for GeneratorInputSchema. */
const GeneratorSchema = z
  .discriminatedUnion("type", [
    SineGeneratorSchema,
    RandomWalkGeneratorSchema,
    NoiseGeneratorSchema,
    StepGeneratorSchema,
    CorrelatedGeneratorSchema,
    StateMachineGeneratorObjectSchema,
    RampGeneratorSchema,
    MeanRevertingNoiseGeneratorSchema,
    TimetableGeneratorSchema,
    WaveformGeneratorSchema,
    ChirpGeneratorSchema,
    ImpulseGeneratorObjectSchema,
    HealthDependentGeneratorSchema,
    FirstOrderLagGeneratorSchema,
    IntegratorGeneratorSchema,
    TransportDelayGeneratorSchema,
    SlewRateLimiterGeneratorSchema,
    SecondOrderGeneratorSchema,
    HysteresisRelayGeneratorSchema,
    WeightedSumGeneratorSchema,
    ExpressionGeneratorSchema,
    GateGeneratorSchema,
  ])
  .superRefine((generator, ctx) => {
    if (generator.type === "state-machine") {
      validateStateMachineGenerator(generator, ctx);
    }
    if (generator.type === "impulse") {
      validateImpulseGenerator(generator, ctx);
    }
    if (generator.type === "expression") {
      validateExpressionGenerator(generator, ctx);
    }
  });

/** How a lifecycle stage modifies a member value: result = value * multiplier + offset. */
const LifecycleEffectSchema = z
  .object({
    multiplier: z.number().optional(),
    offset: z.number().optional(),
  })
  .strict();

/** A health stage with randomized duration range and per-member effects. */
const LifecycleStageSchema = z.object({
  scrap_rate_add: z.number().nonnegative().optional(),
  name: z.string().min(1),
  duration_hours: z
    .tuple([z.number().nonnegative(), z.number().nonnegative()])
    .refine(([min, max]) => min <= max, {
      message: "duration_hours max must be greater than or equal to min.",
    }),
  effects: z.record(z.string(), LifecycleEffectSchema),
});

const ServiceDelays = z
  .record(z.string().min(1), z.number().positive())
  .refine(
    (delays) => Object.keys(delays).length > 0,
    "Specify at least one service delay or omit this field.",
  );

/** Preventive intervals use operating hours; fault repairs use simulated time even when stopped. */
const LifecycleMaintenanceSchema = z
  .object({
    interval_hours: z.number().positive().optional(),
    after_stage_hours: ServiceDelays.optional(),
    repair_after_s: ServiceDelays.optional(),
    /** Stage restored to. Defaults to the first stage. */
    restores_to: z.string().optional(),
  })
  .strict()
  .refine(
    (plan) => plan.interval_hours || plan.after_stage_hours || plan.repair_after_s,
    "Specify interval_hours, after_stage_hours or repair_after_s.",
  );

/** Ordered list of lifecycle stages. Assets progress linearly through them. */
const LifecycleSchema = z
  .object({
    running_member: z.string().optional(),
    /** Integrator member counting operating hours. Starts at the template's `starting_hours` when set. */
    hours_member: z.string().optional(),
    stages: z.array(LifecycleStageSchema).min(1),
    maintenance: LifecycleMaintenanceSchema.optional(),
  })
  .superRefine((lifecycle, ctx) => {
    const seenNames = new Set<string>();
    for (let i = 0; i < lifecycle.stages.length; i++) {
      const stage = lifecycle.stages[i];
      if (!stage) continue;
      if (seenNames.has(stage.name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stages", i, "name"],
          message: `Lifecycle stage names must be unique. Duplicate "${stage.name}". Fix: Rename one stage so each lifecycle stage has a unique name.`,
        });
      }
      seenNames.add(stage.name);
    }
    for (const stage of Object.keys(lifecycle.maintenance?.after_stage_hours ?? {})) {
      if (!seenNames.has(stage))
        ctx.addIssue({
          code: "custom",
          path: ["maintenance", "after_stage_hours", stage],
          message: `Unknown maintenance stage "${stage}". Use one of [${[...seenNames].join(", ")}].`,
        });
    }
    const restoresTo = lifecycle.maintenance?.restores_to;
    if (restoresTo !== undefined && !seenNames.has(restoresTo)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["maintenance", "restores_to"],
        message: `Lifecycle maintenance restores_to "${restoresTo}" is not a lifecycle stage. Fix: use one of [${[...seenNames].join(", ")}].`,
      });
    }
  });

/** Numeric fault effect applied in order: spike (mult), multiplier, offset. */
const FaultEffectSchema = z
  .object({
    multiplier: z.number().optional(),
    offset: z.number().optional(),
    /** Multiplicative spike: value *= spike. Models sudden value spikes. */
    spike: z.number().optional(),
    /** Reported quality while the fault is active (worst-of with observation quality). Object form only. */
    quality: z.enum(["uncertain", "bad"]).optional(),
    /** Auto-clear after this many simulated seconds. Fault duration = max across all effects. */
    duration_s: z.number().positive().optional(),
    /** Linear ramp from no-effect to full-effect over simulated seconds after fault triggers. Omit for instant onset. */
    onset_s: z.number().positive().optional(),
    /** Linear ramp from full-effect to no-effect over simulated seconds after fault clears. Omit for instant recovery. */
    recovery_s: z.number().positive().optional(),
  })
  .strict();

/** Conditions that trigger a fault: member threshold, lifecycle stage, and a Poisson rate per simulated hour. */
const FaultTriggerSchema = z
  .object({
    /** Simple threshold: "member_name < value" or "member_name > value". */
    condition: z.string().optional(),
    lifecycle_stage: z.string().optional(),
    rate_per_hour: z.number().nonnegative(),
  })
  .strict();

/** Pre-failure drift: linear 0 to 1 ramp of multiplier/offset effects over `duration_s` before the fault activates. */
const FaultPrecursorSchema = z
  .object({
    duration_s: z.number().positive(),
    effects: z
      .record(
        z.string(),
        z
          .object({
            multiplier: z.number().optional(),
            offset: z.number().optional(),
          })
          .strict(),
      )
      .refine((effects) => Object.keys(effects).length > 0, {
        message: "Precursor effects must target at least one member.",
      }),
  })
  .strict();

/** A named fault with trigger conditions and per-member effects (numeric or string override). */
const FaultSchema = z
  .object({
    production_effect: z
      .union([
        z.literal("stop"),
        z
          .object({
            derate: z.number().positive().max(1),
            when: z
              .object({ parameter: z.string().min(1), equals: z.number() })
              .strict()
              .optional(),
          })
          .strict(),
        z.object({ scrap: z.number().min(0).max(1) }).strict(),
      ])
      .optional(),
    name: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    trigger: FaultTriggerSchema,
    effects: z.record(z.string(), z.union([FaultEffectSchema, z.string()])),
    /** Optional pre-failure phase. Starts when the trigger fires; the fault activates after duration_s. */
    precursor: FaultPrecursorSchema.optional(),
  })
  .strict();

export {
  ChirpGeneratorSchema,
  CorrelatedGeneratorSchema,
  ExpressionGeneratorSchema,
  FaultEffectSchema,
  FaultSchema,
  FaultTriggerSchema,
  FirstOrderLagGeneratorSchema,
  GateGeneratorSchema,
  GeneratorInputSchema,
  GeneratorSchema,
  HealthDependentGeneratorSchema,
  HysteresisRelayGeneratorSchema,
  ImpulseGeneratorSchema,
  InputPortDefinitionSchema,
  IntegratorGeneratorSchema,
  LeafGeneratorSchema,
  LifecycleEffectSchema,
  LifecycleMaintenanceSchema,
  LifecycleSchema,
  LifecycleStageSchema,
  MeanRevertingNoiseGeneratorSchema,
  NoiseGeneratorSchema,
  ParameterDefinitionSchema,
  ParameterTypeSchema,
  RampGeneratorSchema,
  RandomWalkGeneratorSchema,
  SecondOrderGeneratorSchema,
  SineGeneratorSchema,
  SlewRateLimiterGeneratorSchema,
  StateMachineGeneratorSchema,
  StepGeneratorSchema,
  TimetableGeneratorSchema,
  TransitionSchema,
  TransportDelayGeneratorSchema,
  WaveformGeneratorSchema,
  WeightedSumGeneratorSchema,
};
