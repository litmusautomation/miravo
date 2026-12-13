# Generator catalog

The catalog contains 22 generator types. A computed member uses either a `generator` or a `binding`. A writable command can instead hold a default value. Run `miravo validate` for exact diagnostics. Full docs: `https://miravo.litmus.io/docs/core/generators`.

Common shapes: "A falls to B over N days" → `ramp` (linear) or `first-order-lag` with `initial_value: A` and a constant `expression: "B"` input (exponential approach); "batch S-curve" → `timetable` with `interpolation: linear`; "formula of other tags" → `expression`.

## Source generators (no input)

| Type | Purpose | Key params |
|---|---|---|
| `sine` | Deterministic oscillation (daily cycles, harmonics) | `center`, `amplitude`, `period` (s) |
| `noise` | Gaussian white noise, process variation inside `weighted-sum` (sensor noise: use `observation_effects`) | `center`, `stddev` |
| `mean-reverting-noise` (MRN) | Ornstein-Uhlenbeck: wanders, returns to mean. Preferred stochastic source | `mean`, `tau`, `sigma`, `initial_value?`, `min?`, `max?` |
| `random-walk` | Brownian motion between bounds | `min`, `max`, `step` |
| `step` | Cycle through fixed values, no RNG | `values[]`, `interval` (s) |
| `timetable` | Piecewise schedule over waypoints | `points[{time,value}]`, `repeat`, `interpolation: linear\|step` |
| `ramp` | Linear rise/fall | `rate`, `duration`, `start_value?`, `min?`, `max?` |
| `state-machine` | Probabilistic transitions, String output | `states[]`, `initial`, `transitions[{from,to,rate_per_hour}]` |
| `waveform` | Sawtooth/triangle/square/pulse | `shape`, `center`, `amplitude`, `period`, `duty_cycle?` |
| `chirp` | Frequency sweep (run-up vibration) | `center`, `amplitude`, `start_freq_hz`, `end_freq_hz`, `sweep_duration`, `sweep: linear\|exponential`, `repeat` |
| `impulse` | Transient events (water hammer, spikes) | `baseline`, `amplitude`, `rate_per_hour` XOR `interval`, `decay?` (0-1), `duration_s` |

`waveform`/`chirp` frequencies are Nyquist-validated against the simulated step.

## Dynamic generators (transform an input)

| Type | Purpose | Key params |
|---|---|---|
| `first-order-lag` | PT1 low-pass: thermal/hydraulic inertia. Most important for realism | `tau`, `input`, `gain?`, `bias?`, `initial_value?`, `min?`, `max?` |
| `slew-rate-limiter` | Rate limit (motor ramp, valve travel) | `rate_up`, `rate_down?` (default = up), `input`, `min?`, `max?`, `initial_value?` |
| `integrator` | Accumulator (kWh, level, runtime hours) | `input`, `gain`, `initial_value?`, `min?`, `max?`, `wrap?`+`wrap_at` |
| `transport-delay` | Dead time via ring buffer (pipe, conveyor) | `delay` (s), `input`, `interpolation: linear\|zoh`, `initial_value?` |
| `second-order` | Under/overdamped oscillator (vessel pressure, genset frequency) | `natural_freq_hz`, `damping_ratio`, `input`, `gain?`, `bias?`, `min?`, `max?` |
| `hysteresis-relay` | Two-threshold on/off. `rising`: on above `on_threshold`, off below `off_threshold` (on > off). `falling`: on below `on_threshold`, off above `off_threshold` (on < off; a fill pump) | `input`, `on_threshold`, `off_threshold`, `mode: rising\|falling`, `output_on?`, `output_off?` |
| `weighted-sum` | Combines weighted inputs | `terms[{weight,input}]`, `bias?`, `min?`, `max?` |
| `expression` | One formula over members, params, ports | `expression`, `min?`, `max?` |
| `gate` | Pass/block on a Boolean member | `enabled_member` (declared earlier), `input`, `disabled_value` |
| `health-dependent` | Different source generator per lifecycle stage (sources only, no dynamic generators inside) | `stages: { healthy, early_wear, ... }` |
| `correlated` | `factor * source^power + offset` | `source` (declared earlier), `factor`, `offset`, `power?` |

`first-order-lag`: `out = prev + alpha*(gain*input + bias - prev)`, `alpha = 1 - exp(-dt/tau)`. Typical tau: electrical 0.1-5 s; mechanical/hydraulic 5-60 s; bearing/winding temp 120-600 s; room/tank 300-3600 s; large thermal mass 600-7200 s.

## Inputs

An `input` is one of: `{ member: x }` (same tick, x must be declared earlier), `{ previous_member: x }` (prior-tick process truth; may reference same or later member; use for closed loops and coastdown), `{ generator: {...} }` (inline), `{ port: name }` (another asset, see authoring.md).

## expression

```yaml
type: expression
expression: "heat_delivered_kw / (1.163 * max(primary_supply_temp - primary_return_temp, 1))"
min: 0
```

Bare `name` = member this tick (declare earlier). `$prev.name` = previous tick. `$param.name`. `$port.name`. Operators `+ - * /`, unary minus, parentheses, `min(a,b,...)`, `max(a,b,...)`, `clamp(x,lo,hi)`, `sqrt(x)`, `floor(x)`, `pow(base,exp)` (`x - floor(x)` is a sawtooth); no comparisons (`==`, `>`) or conditionals: a step on a value is a `hysteresis-relay` or `threshold` binding, and `clamp((x - a) * 1000, 0, 1)` is a 0/1 switch at `x = a`. `a-b` is subtraction (names are letters, digits, underscores). Booleans read as 0/1. A non-finite result is an error: guard denominators with `max(..., 0.001)` and `sqrt`/fractional `pow` arguments with `max(..., 0)`. Use it for ratios, energy balances, `max(0, ...)` shapes where `weighted-sum` would need nesting.

## Parameter expressions

Only these fields accept an expression over numeric literals and `$param.X` (`+ - * /`, parentheses, `min`, `max`, `clamp`, `sqrt`, `floor`, `pow`): `gain`, `bias`, `center`, `mean`, `factor`, `offset`, `weight`, `delay`, `on_threshold`/`off_threshold`, `min`/`max` of `weighted-sum`, `expression` and `second-order`, and `initial_value` of lag, second-order, integrator and slew. Every other numeric field is a plain number: `tau`, `sigma`, `rate_up`/`rate_down`, `amplitude`, `period`, timetable `points`, MRN `min`/`max`. A per-instance value there needs its own model (authoring.md, plant patterns). Members, `$prev`, `$port` are rejected there: use `expression`. Parameters must be numeric (`float`/`int`). Division by zero fails with an actionable error. Example: `initial_value: "$param.supply_temp_setpoint_c"` boots a lag at its setpoint.

## Observation effects

Declared per member under `observation_effects`. Applied after generators, lifecycle and faults: they change the reported value and quality, not process truth. Illegal on `property` and `readwrite`/`write` members. Declare in this order: noise/drift/outlier/noise_burst, then `quantize`, then `deadband`/`stuck`.

| Type | Params | Quality | Models |
|---|---|---|---|
| `white_noise` | `strength` (0-1, relative to scale) | good | measurement noise floor |
| `drift` | `tau` (s), `sigma` (0-1) | good | calibration drift |
| `outlier` | `probability`, `magnitude` (keep <= 0.5) | uncertain | spike interference |
| `gap` | `probability`, `duration` (ticks, default 10) | bad | dropout |
| `noise_burst` | `probability`, `duration` (ticks, 5), `strength` | uncertain | RF interference |
| `quantize` | `resolution` XOR `bits` (8-24, needs `eu_range`) | good | ADC steps |
| `deadband` | `absolute` XOR `percent` of `eu_range` span | good | report-by-exception |
| `stuck` | `probability` (per tick), `duration_s` (n or `[min,max]`), `quality: good\|uncertain` | `quality` | frozen transmitter; timestamp keeps moving |

Scale for relative params: effect `scale` if set, else `eu_range` span; neither is a validation error. For wide ranges (span > 100) set `scale` explicitly. `quantize` coarser than 1% of span or `deadband` above 5% triggers a realism lint warning.

Fault effects can also set `quality: uncertain | bad` while active, for example `{ multiplier: 0, quality: bad, duration_s: 900 }` (transmitter failure).

## Non-linear physics

`correlated` with `power: 2` (head, pressure vs speed) or `3` (fan/pump power); `expression` for ratios and clamps; `first-order-lag` for heat transfer. Report approximations that affect the requested result.
