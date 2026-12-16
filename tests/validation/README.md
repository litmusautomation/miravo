# Validation Framework

Miravo's validation suite separates engine mechanics, cross-model contracts and
physical realism. Each layer tests a different claim.

## Run

```bash
# All validation tests
bun test tests/validation/

# Opt-in full-plant runs of the built-in Kestrel plant (tests/soak), outside CI
bun run test:soak

# Cross-model contracts
bun test tests/validation/contracts/

# Physical realism only
bun test tests/validation/physical/

# Single model
bun test tests/validation/physical/pump-realism.test.ts
```

## Full-plant runs (`tests/soak/`)

These boot the built-in Kestrel plant through the loader `miravo start` uses and step it with the
production scheduler. They take minutes, so they stay out of `bun run test:integration` and CI. Run
them with `bun run test:soak` before changing Kestrel or the plant-flow engine. Each file shares one
simulation per time step across its checks.

| File                       | Simulation                                                     | Checks                                                                                                                                | Time        |
| -------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `kestrel-lots.test.ts`     | 10 days at 600 s and 4 days at 600 s with a 10 % lab fail rate | Cure times, FIFO, lot ids, first-lot ship window, per-lot balance, QA release and rejection, dock staging                             | about 4 min |
| `kestrel-cure.test.ts`     | 30 days at 600 s and 7 h at 60 s                               | Monthly cure-excursion rate under 2 %, injected heater failure and recovery                                                           | about 8 min |
| `kestrel-dispatch.test.ts` | 16 h at 30 s and 2 h at 1 s                                    | Trailer and door windows, route totals, dock door, cutter changeover, pack weights of partial lots, QA hold at the dock, dock staging | about 55 s  |
| `kestrel-day.test.ts`      | 24 h at 10 s                                                   | Day/night utility loads, lead compressor handover, chiller staging, kettle water and coater bindings, cutter at half speed mid-lot    | about 65 s  |
| `kestrel-phases.test.ts`   | 2.5 h at 5 s                                                   | Booth portions, mixer phases and cutter roll ends, each through a stop                                                                | about 8 s   |

The whole suite takes about 14 minutes on one core (measured December 2026 on an arm64
workstation). It is not scheduled. A weekly scheduled CI job with a 30-minute timeout would cover
it. The month-long cure run dominates.

## Structure

```
tests/validation/
├── README.md                          # This file
├── engine/                            # Engine mechanics tests
│   ├── observation-effects.test.ts    # 5 effect types (noise, drift, outlier, gap, burst)
│   ├── tick-pipeline.test.ts          # Two-layer model (process vs observation)
│   └── fault-onset-recovery.test.ts   # Onset/recovery ramp profiles
├── contracts/                         # Cross-model engine/content contracts
│   ├── live-boot-contract.test.ts     # Boot state of every built-in model
│   └── stopped-state-contract.test.ts # Gating + stopped-state consistency
└── physical/                          # Per-model realism tests
    ├── pump-realism.test.ts           # Centrifugal pump (reference model)
    ├── boiler-realism.test.ts         # Hot-water boiler
    ├── motor-realism.test.ts          # AC induction motor
    ├── compressor-realism.test.ts     # Air compressor
    ├── conveyor-realism.test.ts       # Belt conveyor
    ├── hvac-rtu-realism.test.ts       # HVAC rooftop unit
    ├── cleanroom-realism.test.ts      # GMP cleanroom zone
    ├── heat-substation-realism.test.ts # District heating substation
    ├── chiller-condenser-water.test.ts # Water-cooled chiller bound to a cooling tower
    ├── cooling-tower-realism.test.ts  # Cooling tower (condenser water)
    ├── cold-room-realism.test.ts      # Cold room: door load, defrost, loss of refrigeration
    ├── dry-room-realism.test.ts       # Dry room: dew point, wheel and regeneration faults
    ├── variable-frequency-drive-realism.test.ts # VFD: ramp, DC bus, trip; motor/pump follow it
    ├── flow-control-valve-realism.test.ts # Control valve: Cv characteristics, pump inlet, faults
    ├── tank-realism.test.ts           # Storage tank
    └── genset-realism.test.ts         # Diesel generator
```

## Layers

### `engine/`

These tests validate scheduler and observation mechanics:

- process vs observation layering
- onset/recovery ramp behavior
- observation-effect correctness

### `contracts/`

These tests validate cross-model engine/content contracts:

- stopped-state gate behavior
- exact `disabled_value` behavior for hard-stop members and nested gated generator nodes
- stopped-state fault-condition consistency across models

These tests establish cross-model contracts. They do not establish physical
realism.

### `physical/`

These tests validate model realism:

- reference scenarios anchored in engineering laws or equipment specs
- physical invariants and cross-member relationships
- transient shape and convergence behavior
- causal fault signatures
- inertial shutdown and decay behavior for thermal, pressure, and transport states

Hard-stop behavior belongs in `contracts/`; inertial behavior belongs in `physical/`.

## Physical Test Rules

Physical realism tests should prefer:

1. Physics or engineering references over model-derived equations
2. Directional and ratio assertions over broad absolute bands
3. Transient shape checks over snapshot-only assertions for dynamic members
4. Cross-member invariants over isolated scalar checks

Physical realism tests should avoid being reduced to:

- `eu_range` clamp checks
- deterministic seeding checks
- exact gate `disabled_value` checks
- pure model-wiring regression guards with no physical claim

Those checks belong in `contracts/` or `engine/`.

## Tag Realism Tests (required for every model)

Every `physical/<model>-realism.test.ts` file **must** include a
`describe("<Model>: Tag Realism")` block that catches the following classes
of synthetic tag. These tests exist because bounds/gain/fault tests alone
cannot distinguish realistic from synthetic data. A constant vibration of
1.2 mm/s passes every bounds check, formula verification, and fault multiplier
test, yet an operator would instantly recognize it as fake.

### Required test categories

| Category                     | What it catches                                                              | Test pattern                                                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Cross-member correlation** | Vibration/tension/noise independent of operating conditions                  | Collect tag at two operating points (e.g., high speed vs low speed), assert `median(high) > median(low)`                           |
| **Per-cycle variation**      | Every cycle produces identical values (deterministic timetables, hysteresis) | Track state transitions, measure cycle durations, assert `std(durations) > threshold`                                              |
| **Temporal diversity**       | Schedules/setpoints repeat identically forever (no day-to-day variation)     | Collect setpoint tag over many ticks, filter to active values, assert `std > threshold` that exceeds pure timetable step variation |
| **Multi-modal profiles**     | Smooth sine/constant MRN where discrete operating modes expected             | Collect tag, bin into ranges (high/low/idle), assert each bin has sufficient samples                                               |
| **Internal load variation**  | Process inputs (heat load, return temp, demand) are static                   | Collect load tag at high time multiplier, assert both high and low values appear                                                   |

### Why bounds/gain/fault tests miss these issues

The existing test categories validate the **engine pipeline**. They answer
"does the math work?":

- **Bounds checks** pass for any constant value inside `eu_range`
- **Formula verification** (power ≈ 0.001×speed + 0.12×load) passes regardless
  of whether load is constant or stepped. The formula is correct either way
- **Fault signatures** (multiplier ×2.5) pass as long as the multiplier is
  applied. The baseline tag's realism doesn't matter
- **Dynamic response** (first-order-lag reaches 63% at tau) passes for any
  input shape. The lag math is correct even on a synthetic input
- **Observation effects** (process ≠ observed) pass as long as noise is added

Tag Realism tests ask whether the signal behaves like an industrial tag.

### Anti-patterns that Tag Realism tests must catch

```
# BAD: Vibration independent of speed/load
vibration:
  generator:
    type: health-dependent
    stages:
      healthy: { type: mean-reverting-noise, mean: 1.2, ... }

# GOOD: Vibration correlates with speed and load
vibration:
  generator:
    type: weighted-sum
    terms:
      - { weight: 1.0, input: { generator: { type: health-dependent, ... } } }
      - { weight: 0.00015, input: { member: speed_feedback } }
      - { weight: 0.02, input: { member: current } }

# BAD: Deterministic timetable repeats identically forever
speed_command:
  generator:
    type: timetable
    points: [{ time: 0, value: 1200 }, ...]

# GOOD: Timetable + MRN overlay for day-to-day variation
speed_command:
  generator:
    type: weighted-sum
    terms:
      - { weight: 1.0, input: { generator: { type: timetable, ... } } }
      - { weight: 1.0, input: { generator: { type: mean-reverting-noise, sigma: 50, tau: 3600, ... } } }

# BAD: Constant load/demand with no temporal pattern
load_factor:
  generator:
    type: mean-reverting-noise
    mean: 0.72

# GOOD: Shift-based timetable + noise overlay
load_factor:
  generator:
    type: weighted-sum
    terms:
      - { weight: 1.0, input: { generator: { type: timetable, ... } } }
      - { weight: 1.0, input: { generator: { type: mean-reverting-noise, ... } } }
```

## How Physical Bands Are Derived

Test bands come from physics and real equipment specs, not from whatever the model
happens to produce.

Sources:

- Pump curves: KSB affinity laws (flow ∝ speed, head ∝ speed²)
- Vibration limits: ISO 10816-3 severity zones
- Sensor accuracy: Endress+Hauser, Yokogawa, Emerson datasheets
- Thermal constants: Equipment-specific time constants from manufacturer data
- Electrical ratings: Motor nameplate data, VFD ramp times

## The Golden Rule

> **Never widen test bands to make a failing test pass. Fix the model.**

If a test fails, the model is wrong, not the test. The test represents physical
reality. Widening a band from `[40, 46]` to `[25, 70]` validates nothing. A
test that passes for any plausible value is not a test.

## Migration Note

Some assertions under `physical/` mix realism checks with contract checks. New
tests should land in the correct layer immediately, and older files should be
migrated incrementally instead of copied as-is.

## Adding Validation for a New Model

Follow the workflow in `skills/miravo/SKILL.md`:

1. Research real equipment specs (manufacturer datasheets)
2. Derive expected values from physics (affinity laws, thermal constants, electrical ratings)
3. Add any shared engine/content invariants to `contracts/` if they apply across models
4. Write the physical realism test file with tight, falsifiable assertions
5. Keep engine and contract assertions out of the realism file unless they are also testing engine contracts directly
6. Run tests, fix model, iterate until all pass
7. Verify: stopped-state contracts, no impossible values, realism bands, transient behavior

### Required test structure for a new model

Every `physical/<model>-realism.test.ts` must include **all** of these sections:

| Section                    | What it tests                                  | Example describe block                  |
| -------------------------- | ---------------------------------------------- | --------------------------------------- |
| Stopped State              | Gated members zero, thermals decay             | `"<Model>: Stopped State"`              |
| Steady State               | Physics-derived bands at rated operating point | `"<Model>: Steady State Gains"`         |
| Dynamic Response           | First-order-lag shape, slew ramp               | `"<Model>: Dynamic Response"`           |
| Cross-Member Relationships | Gain formulas, power residuals                 | `"<Model>: Cross-Member Relationships"` |
| Observation Effects        | eu_range compliance, process≠observed, seeding | `"<Model>: Observation Effects"`        |
| Fault Signatures           | Causal effects per fault spec                  | `"<Model>: Fault Signatures"`           |
| Lifecycle Degradation      | Stage transitions, effect ramp                 | `"<Model>: Lifecycle Degradation"`      |
| **Tag Realism**            | Correlation, variation, multi-modal profiles   | `"<Model>: Tag Realism"`                |

The **Tag Realism** section is mandatory. See the "Tag Realism Tests"
section above for the required test categories and patterns. A model without
Tag Realism tests will pass all other sections with synthetic-looking data.

Use `tests/validation/contracts/stopped-state-contract.test.ts` as the contract
pattern and `tests/validation/physical/pump-realism.test.ts` as the realism
pattern.
