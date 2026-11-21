# Miravo Core Engine

Miravo runs a deterministic simulation engine. YAML config -> engine -> tick loop -> member values -> event bus -> protocol adapters. Same seed + same config = identical output.

Diagrams: `docs/wiki/diagrams/01-core-engine.md`. User docs: https://miravo.litmus.dev/docs/core/architecture, `/generators`, `/lifecycle-and-faults`, `/production-lines`, `/persistence`.

## Module map

Paths are relative to `packages/`. `shared/` holds schemas and types; `core/src/` holds the runtime.

| Path | Role |
| --- | --- |
| `shared/src/schemas/model-schema.ts` | Zod schema for `.asset.yaml`. Source of truth for model types. Siblings: `generator-schemas.ts`, `binding-schemas.ts`, `method-schemas.ts`, `model-validation-helpers.ts`, `observation-effects.ts`. |
| `shared/src/schemas/template.ts` | Zod schema for `.miravo.yaml` (`areas`, `lines`, `shifts`, `settings`). |
| `shared/src/schemas/commands.ts` | `EngineCommandSchema` union and `CommandResultSchema`. |
| `shared/src/schemas/persistence.ts` | Persisted snapshot schema. Validated before restore. |
| `shared/src/schemas/engineering-units.ts` | Controlled unit vocabulary shared by validation, MQTT metadata, OPC UA. |
| `shared/src/types.ts` | Runtime interfaces (`Generator`, `GeneratorContext`, `AssetGraphSnapshot`, `AssetGraphDelta`, `ProtocolAdapter`). Derived via `z.infer`. |
| `shared/src/expression.ts` | Hand-written tokenizer + recursive-descent parser (no eval) for `$param` coefficient expressions and the `expression` generator. |
| `shared/src/health-tracker.ts` | `HealthTracker`: adapter `healthy`/`busy`/`saturated` from drain results (5-tick saturation). |
| `core/src/rng.ts` | xoshiro128** `createSeededRNG(seed)` with `fork`. |
| `core/src/model-compiler.ts` | `compileModel()`: topological member order, dependency and reference checks, fault-condition syntax. |
| `core/src/asset-graph.ts` | `AssetGraph`: runtime source of truth (`Map<id, AssetNode>`), `snapshot()`. |
| `core/src/asset-runtime.ts` | `AssetRuntime`: model registry, spawn (forked RNG, varied params), parameter/member writes. `asset-runtime-writers.ts` validates writes. |
| `core/src/scheduler.ts` | `Scheduler`: tick loop, substeps, delta. Helpers in `scheduler-helpers.ts` (`writeMemberValue`) and `asset-evaluator.ts` (`evaluateInstance`). |
| `core/src/lifecycle.ts` | `LifecycleEngine`: operating hours, stage transitions, effects, `maintain()`. |
| `core/src/fault-engine.ts` | `FaultEngine`: triggers, onset/recovery, precursors, effects. `fault-condition.ts`, `fault-precursor.ts` split out. |
| `core/src/observation/` | `ObservationChain` and one file per effect. |
| `core/src/generators/` | One file per generator; `index.ts` routes, `leaf.ts` holds leaf types. |
| `core/src/input-ports.ts`, `template-inputs.ts` | Cross-asset input ports: resolution and template validation. |
| `core/src/line/` | Line layer: `runtime.ts`, `members.ts`, `calendar.ts`, `rng.ts`. |
| `core/src/engine.ts` | `createEngine()`. Siblings: `adapter-manager.ts`, `command-executor.ts`, `method-invoker.ts`, `engine-introspection.ts`. |
| `core/src/event-bus.ts`, `event-log.ts` | Typed `mitt` bus; bounded ring buffer (10k) event log with cursor pagination. |
| `core/src/state-persistence.ts`, `persistence-match.ts` | Snapshot save/restore; per-template match (unchanged / changed / not-found) on restart. |
| `core/src/template-registry.ts`, `asset-id-counters.ts` | `TemplateRegistry`: loaded templates by id, load/unload/clear. Per-template generated-id counters; unload keeps a prefix counter at the highest live suffix (standalone assets can share a template prefix). A load whose id equals a loaded template from another path is refused naming both paths (ids collide after normalization); the LE static planner returns the same canonical id. |
| `core/src/control-plane.ts` | Publish-only retained `$miravo/{name}/*` metrics/state topics. No inbound command topic; commands go through admin HTTP. |
| `core/src/content/content-catalog.ts` | `ContentCatalog`: layered content resolution. |
| `core/src/config-loader.ts` | `loadAssetModel`, `loadTemplate`: YAML -> Zod -> typed object. `config-parse.ts` holds the shared parse step: every Zod issue becomes a `SchemaDiagnostic` (path, 1-based line, hint) built by `shared/src/schema-diagnostics.ts`. |
| `content/src/index.ts` | `@miravo/content`: built-in models and template bundles. |

## Data flow and layers

Config -> runtime (mutable assets) -> scheduler -> generators -> line runtime -> `AssetGraph` -> bus -> adapters. Flow is one-way. Components talk through the typed bus, never by direct reference.

Every member value passes through three stages:

- **Process**: generators, lifecycle effects, fault effects produce the true value. Fault triggers read prior-substep process truth (`previousProcessValues`, falling back to `asset.members` for members the process map lacks, such as passive ones).
- **Bootstrap**: on scheduler construction and on every later `asset:created`, one evaluation at the current `simulationTime` writes live `node.members` so `running`, `health_state` and gated outputs are right right after spawn/restore. It does not advance lifecycle, evaluate faults, or fill `previousMembers`/`previousProcessValues`. It skips observation effects, so a new healthy asset never starts with a fabricated dropout. Station initialization and zero-duration line steps also leave `previousProcessValues` empty until the first full asset evaluation. This preserves the initialized-member fallback for `$prev` and `previous_member`, including self-references, and the first-tick fault guard.
- **Observation**: noise, drift, outliers, dropouts etc. corrupt the process value before it reaches the graph and adapters. Only observation effects (and fault `quality` effects) degrade quality. Plain faults do not.

### Tick pipeline

`dt = tickIntervalMs * timeMultiplier / 1000`. The scheduler runs `n = min(ceil(dt / max_step_s), max_substeps)` equal substeps (defaults 1 s, 60). Behavior depends on simulated time, never tick count, so acceleration does not change semantics. One `tick:complete` and one delta per wall tick; the delta compares final values/quality with start-of-tick state, so members that change and return are omitted. Pause target (`--run-for`, `setPauseTarget`): the final tick's `dt` is shortened to the remaining time and its substeps recomputed, so simulation time lands exactly on the target before the engine pauses; `resume` clears it. Circuit breaker: 5 consecutive tick errors. Overrun threshold: `overrun_threshold_multiplier` (default 1.5, range 1-10). An overrun emits `engine:warn` (context `tick-overrun`, counted in `tickOverrunsCount` only); `engine:error` increments `engineErrorsCount`, sets `core.lastEngineError`, and is stored in the EventLog and broadcast on the WS `engine` channel.

Rates: faults, `state-machine` transitions and `impulse` use `rate_per_hour`, converted per step as `p = 1 - exp(-rate * step_s / 3600)`. Fault timers (`duration_s`, `onset_s`, `recovery_s`), the 60 s lifecycle ramp and impulse decay are seconds. Random-walk increments scale with `sqrt(dt)`. White noise and observation artifact probabilities stay per evaluation (sampling artifacts, not fault rates). Nyquist checks use the substep.

Per substep:

1. Resolve cross-asset input ports for all assets from the previous completed substep (see Input ports).
2. Per asset: advance lifecycle (hours, stage transitions; scheduled maintenance when due).
3. Evaluate fault triggers (skipped on an asset's first tick: no prior process data exists, so probability faults must not fire before first output). A fault with a `precursor` enters its precursor phase instead of activating.
4. Seed `inTickMemberValues` with passive members (properties, command targets, writable overrides).
5. For each generator- or binding-backed member **in declaration order**: generate -> lifecycle effects -> fault effects -> integer coercion -> store process value -> observation chain -> fold quality (worst-of) -> clamp to `eu_range` -> integer coercion -> `writeMemberValue`. Integer data types (`Int32`, `UInt16`, `UInt32`) truncate toward zero and clamp to the type range (`coerceToDataType`), so process truth, MQTT, OPC UA, Modbus and the admin API all see the same whole number; generators keep fractional internal state (an integrator accumulates 0.4 per tick and publishes 0,0,1,1,2...). Bindings skip observation and clamp. Gated-off members (gate returned `disabled_value`) skip observation.
6. Copy `inTickMemberValues` -> `previousProcessValues`, observed values -> `previousMembers`.
7. Line step (see Line layer).

Steps in 5 run per member in one loop, not as global passes. `GeneratorContext.currentValue` comes from `previousMembers` (last observed value), so generators needing continuity track the observed tag.

### Observation chain

Effects: `white_noise`, `drift` (AR(1)/OU), `outlier`, `gap`, `noise_burst`, `quantize`, `deadband`, `stuck`. Effect types and params: https://miravo.litmus.dev/docs/core/lifecycle-and-faults.

- **Ordering rule (validated at load):** additive effects (`white_noise`, `drift`, `outlier`, `noise_burst`) first, then `quantize`, then `deadband`/`stuck`. `gap` is unordered. Quantization must follow the noise it digitizes; reporting effects must see the quantized value.
- Quality folds worst-of; effect `timestamp` is last-writer-wins in chain order.
- `gap` freezes value and timestamp. `stuck` freezes value only, so a `good` freeze is a silent failure the consumer must detect.
- Scale comes from the effect's `scale` or the member's `eu_range` span, resolved when the chain is created. Changing `eu_range` at runtime without rebuilding the chain leaves scale stale. Neither present is a validation error.
- Illegal on `property` and `readwrite`/`write` members.
- Fault `quality: uncertain|bad` (object-form effects only) sets quality while active. Reaches MQTT `quality`, the OPC UA StatusCode and Sparkplug’s standard `Quality` property (uncertain/bad -> BAD=0, good -> GOOD=192); Modbus has no quality channel.

### Faults

- Effect order: spike (`*=`), multiplier (`*=`), offset (`+=`). String effects short-circuit. Lifecycle effects: `value * multiplier + offset`.
- Ramps: onset `fraction = min(1, elapsed/onset_s)`; recovery `max(0, 1 - recoveryElapsed/recovery_s)` per effect. Omitted = instant.
- Gotcha: `evaluateFaults()` increments `elapsed` for already-active faults before evaluating new triggers, so a fault activated this tick applies zero onset fraction until the next tick.
- Gotcha: `FaultState.recoverySeconds` is the max `recovery_s` over the fault's effects (lockout length); each effect still ramps with its own value.
- Precursors (`faults[].precursor`): effects ramp 0 to 1 over `duration_s` before activation; no `fault:triggered`, no `activeFaults` entry, observable only through member values. Consumes no RNG draws (models without precursors keep identical RNG consumption). `triggerFault` (admin `inject`) skips the precursor by default. With `gradual: true` (`inject --gradual`), it enters the same precursor state as an automatic trigger; a missing declaration rejects with a model-edit hint, and a repeated gradual trigger preserves the running timer. `clearFault` reports whether it cleared an active fault or cancelled a precursor, so the command executor accepts both. `clear-faults` and maintenance also cancel precursors silently. Precursor state persists.

### Lifecycle and maintenance

- `stageStartHours += duration`, not `= operatingHours` (keeps fractional carry-over).
- Optional `lifecycle.running_member` (Boolean member in the same model): hours advance only while its previous-step value is true; absent = always. Every built-in model sets it except `storage-tank` (passive), so line stations stop wearing off shift/on break/down (station state drives `run_command`, or the speed/load behind `running`). Spawn-time `starting_hours` ignores the gate. Optional `lifecycle.hours_member` (integrator member, e.g. `runtime_hours`) starts at `starting_hours` + its `initial_value` (must be a number) and resumes from the persisted operating hours after a state restore; set on every built-in with an hours counter. Ramps still settle while stopped.
- If a capped step crosses several stages, every transition emits; only the last drives the blend.
- Maintenance is a lifecycle reset, not a rewind: `operatingHours` keeps counting; stage hours restart; per-stage randomized durations are kept; effects ramp back over 60 s; faults clear. Entry points: `reset-lifecycle` method (manual) and `lifecycle.maintenance.interval_hours` (scheduled). `startingHours` anchors the schedule at spawn. A template assignment `maintenance: { interval_hours, restores_to? }` overrides the model's `lifecycle.maintenance` per asset (`SpawnOptions.maintenance`); an unknown `restores_to`, or `maintenance` on a model with no lifecycle, is refused with a `MiravoError` at spawn. `stageStartHours` and `lastMaintenanceHours` persist.

## Generators

Types (formulas: https://miravo.litmus.dev/docs/core/generators):

- Leaf: `sine`, `noise`, `random-walk`, `step`, `correlated`, `state-machine`, `ramp`, `mean-reverting-noise`, `timetable`.
- Composite: `health-dependent` (dispatches by lifecycle stage; imports `leaf.ts`, not `index.ts`, to avoid a cycle).
- Dynamic: `first-order-lag`, `integrator`, `transport-delay`, `slew-rate-limiter`, `second-order`, `hysteresis-relay`, `weighted-sum`, `expression`, `gate`.
- Signal: `waveform`, `chirp`, `impulse`.

Contracts:

- Generators are per-asset; stateful ones (`random-walk`, `state-machine`, lag family) hold closure state, not `context.currentValue`.
- Dynamic generators take `input`: `{member}` (same-tick, must be declared earlier), `{previous_member}` (prior-substep process truth; may point at itself or later members), `{param}`, `{port}`, or inline `{generator}`. `resolveInput()` is strict: non-numeric/non-finite results raise `GeneratorConfigError`, never coerce to 0. `resolveScalarInput()` preserves scalars for `gate`.
- Coefficient fields accept `"$param.X"` or an expression over literals and `$param` refs (`+ - * /`, unary minus, parentheses, `min/max/clamp/sqrt/pow`). `param-ref.ts` caches parsed ASTs per string. Member/`$prev`/`$port` refs in these fields are rejected at schema time with a hint to use `expression`. Non-finite results (division by zero) raise actionable runtime errors.
- `expression` generator: one expression per step, then `min`/`max` clamp. Bare name = current-substep member (same ordering rule as `input.member`), `$prev.name`, `$param.name`, `$port.name`. Booleans read 0/1. Guard denominators with `max(..., 0.001)`.
- `transport-delay` without `initial_value` holds the first input until the delay elapses (history capped at 10k entries). Lag-family `initial_value` accepts `$param` expressions.
- `integrator.wrap: true` requires `wrap_at > 0` (schema + runtime guard).
- Periodic generators are Nyquist-validated at start against the simulated step: `period >= 2 * step_s`, chirp `end_freq_hz < 0.5 / step_s`. Hard fail; warning below 5 samples/cycle.
- Numeric generator parameters must exist and be `float` or `int`. `string`/`bool` parameters are identity/config metadata only.

### Input ports (cross-asset)

Generators cannot read other assets' members. A model declares numeric `inputs:` ports (`default`, `unit?`); a template assignment binds each to `{asset: <explicit assignment id>, member}`. Bindings live on `AssetNode.inputBindings` and persist. `count > 1` gives every asset the same binding.

`resolveInputPorts()` runs once per substep before any asset evaluates and reads the source's `previousProcessValues`, written only when that asset finishes a substep. All readers see the same previous-substep snapshot: independent of evaluation order; cycles and self-bindings are well defined with one substep of lag. First substep reads the source's bootstrapped value. Falls back to `default` when unbound, source gone, or non-finite. `miravo spawn` leaves ports unbound; bindings cannot cross templates.

Validation: model schema (undeclared port, name collisions), `validateTemplateInputs()` via `validateFullTemplate` and `miravo lint` (which also warns when a port's `unit` differs from its source member's), and `AssetRuntime.spawn` rejects undeclared ports. Runtime template load (`miravo load`, Console) runs the same bounds and binding checks.

## Line layer

`core/src/line/` resolves serial 1:1 production after asset evaluation in every substep. Template `lines[].flow` declares source, stations (explicit assignment IDs, `ideal_cycle_s`, `scrap_rate`, `cycle_cv`, `minor_stops`, `buffer_after`) and the last station feeds an unlimited sink; top-level `shifts` gives weekly patterns, breaks and part-count changeovers (optional `resets: [member]` restarts generated station-model members from their initial value when the changeover starts, e.g. `tool_wear_pct`; non-generated names and the lifecycle `hours_member` are refused by `validateTemplateLifecycle`, which also checks per-asset `maintenance` plans). No joins, routing or BOMs. User contract: https://miravo.litmus.dev/docs/core/production-lines; OEE reference consumer: `examples/oee-reference/`.

- **Read -> resolve -> commit.** Read previous committed station/buffer state, resolve cycle completions event-by-event (upstream first, ties by station index), commit one snapshot via `writeMemberValue` and tick deltas. Independent of asset declaration order.
- Station instances copy member definitions and append injected members; shared compiled models stay unchanged. Station RNG is an identity-stable fork of the engine seed, independent of declaration order (scrap draws use it).
- Injected members: `state` (UInt16), `state_label`, `stop_reason`, `good_count`, `scrap_count` (UInt32, wrap), ideal/actual cycle time, `time_<state>_s` per state, `scheduled_time_s` (excludes `off_shift` and shift breaks; changeovers and manual stops stay in), `run_id`. Machine-level `part_count`/`cycle_time` do not exist on station models (single source of truth).
- State precedence: `off_shift` > `down_planned` (break/changeover) > `down_unplanned` (stop-effect fault) > `blocked` > `starved` > `running`; `starved` = empty input buffer and upstream not `running`; speed following: a `running` station with empty input and a running feed waits (`inProcess` false, no progress, no cycle event, never takes from an empty buffer) and accrues `time_running_s`, so a faster station shows performance < 100%, not lost availability; buffer-level speed control (`PACING_LEVEL_SHARE` = 0.5, `#cycleOf`): station i>0 whose upstream is `running` and whose input level <= floor(upstream `buffer_after.capacity`/2) uses `max(own cycle, upstream's effective cycle)` (recursive, includes derate), above half its own cycle, so buffers settle around half full; upstream not `running` -> no pacing; `idle` only with no shift schedule and nothing to do. Codes: 0 running, 1 idle, 2 starved, 3 blocked, 4 down_planned, 5 down_unplanned, 6 off_shift.
- Cycle spread: each part's cycle is ideal × (1 + |N(0, `cycle_cv`)|) (default 0.02), drawn at part start from a `forkStable("line-cycle")` child of the station's asset RNG so generator noise is unchanged; a paced downstream follows its feed's mean cycle, not each part's.
- Minor stops: optional `minor_stops: { rate_per_hour, mean_s }` per station. While a part is in process, a Poisson clock (rate per hour of processing time) fires short unplanned stops with exponential durations averaging `mean_s`; the station goes `down_unplanned` with `stop_reason: minor_stop`. Draws come from the station's cycle RNG stream, so results are deterministic per seed and independent of time acceleration. Omitted = none.
- Fault `production_effect`: `stop`, `{derate}` (cycle time / factor), `{scrap}` (added probability). Lifecycle stages may add scrap via `scrap_rate_add`.
- Gating: a non-running station writes the asset's `run_command` false. A manual false stays a user override; automatic gating never creates one. Membership in a station, not member names, controls gating; an out-of-band Start while stopped is corrected in the member and delta. Interrupted cycles keep progress.
- Conservation: `sourceOut = scrap + sinkIn + buffers + inProcess` (initial buffer material counts in `sourceOut`).
- Counters reset on engine start/reset with a new per-line UUID `run_id`. No counter persistence; reloaded templates rebuild topology with fresh counters. A runtime-initialized station queues a full snapshot (including zero counters) for the next delta.
- Removing one station is rejected; unload its template (`unloadTemplate`). Runtime template load preflights explicit-ID collisions and injected-member compatibility, and rolls back assets, line registrations, models, naming counters and RNG on failure. A template loads at most once: identity is the template id (`templateIdFor` in `shared/lib/asset-naming.ts`: catalog bundle id; a local entry that is the only `.miravo.yaml` in its folder uses the file stem; otherwise the slug of the template `name`; `templateIdForEntry` in `cli/lib/template-utils.ts` applies it), and a second load is refused with `Template '<id>' is already loaded`. Generated ids are `<templateId>-<modelSeg>-NNN`, boot template included. Explicit ids and every reference to them (stations, inputs, changeovers, pipes) get the same `<templateId>-` prefix unless already there (`scopeTemplateAssetIds`, `shared/lib/template-scope.ts`), so two templates may share explicit ids; the UNS path keeps the id as written (`SpawnOptions.browseName`), so MQTT topics and OPC UA nodes do not change. Load refuses an explicit id or UNS path already in use, listing every clash with its owner. Commands taking `assetId` and `getAssetDetail` accept the written id while exactly one loaded asset matches (`AssetRuntime.assetIdCandidates`); an ambiguous one fails listing the full ids; counters (`asset-id-counters.ts`) reset when the template unloads and on factory reset. Static LE generated-ID counters advance only for unnamed assignments, matching runtime spawning.
- `/api/state` includes line summaries and station signals.

## Engine

`createEngine(opts)` returns `{ bus, runtime, scheduler, graph, start, stop, execute, invokeMethod, getState, getMetrics, getAssetDetail, getModelSchema, getEventLog, registerAdapter, registerAvailableAdapter, enableAdapter, disableAdapter, getAvailableAdapters, setTemplateLoader, getLoadedTemplates }`.

- `execute(command)` is async and never throws; returns `{ success, command, correlationId?, message, data?, error? }`, including when the reset persistence write fails. Commands: `spawn`, `removeAsset`, `setParameter`, `setMember`, `triggerFault`, `clearFault`, `pause`, `resume`, `setSpeed`, `unquarantine`, `invokeMethod`, `loadTemplate` (`templatePath`), `unloadTemplate` (`templateId`), `resetFactory` (no fields), `enableAdapter`, `disableAdapter`. Fields: `shared/schemas/commands.ts`.
- States: `idle | running | paused | stopped`, `engine:state-changed` on every transition.
- `start()` is async. With persistence on, it restores the snapshot (every saved template reloads; see Persistence; pre-enabled adapters are reconciled to the saved set), runs the optional `beforeRun` hook, flushes, then starts the scheduler. Pre-start adapter reconciliation is fail-closed: warning-grade shutdowns abort startup.
- `stop()` flushes persistence, drains adapters in parallel with a per-adapter timeout, clears the bus, closes the event log.
- Runtime reconfiguration validates the patch before stopping an adapter. Only successful replacement starts commit settings; a failed start leaves it disabled with the last successful configuration. Persistence restores disabled configurations into the registry without opening listeners, subject to the same fail-closed secret restoration as enabled connections.
- `disableAdapter()` can succeed with `data.stopWarning: true` when shutdown was incomplete; callers needing fail-closed reconfiguration must treat that as unsafe.
- Adapter registry: `registerAvailableAdapter(name, factory, defaultConfig)` then `enableAdapter`. `getState()` exposes `availableAdapters`.
- Events (19): `tick:complete` (`graph` + `delta`), `asset:created|removed|maintenance`, `lifecycle:changed`, `fault:triggered|cleared`, `engine:started|stopped|warn|error|state-changed|restored|template-state-discarded|reset`, `adapter:enabled|disabled`, `template:loaded|unloaded`. `engine:template-state-discarded` carries `{templateId, templateName, templatePath, reason: changed|not-found, loadedAs?}`; `engine:restored` and `engine:reset` carry `templateCount`. `warn` is non-error (saturation, persistence recovery); `error` is a real error.

### Model methods

`setParameter` and `setParametersAtomic` return `MemberWriteResult`, like member writes. `parameter-validation.ts` supplies the numeric type, finite-value, safe-integer and bounds checks for template validation and runtime writes. Rejected controls return the actionable reason without emitting `engine:error`. Successful member and parameter batches emit `runtime:changed` after application, including while paused. The scheduler also emits this event after speed changes, entering/leaving quarantine and pause-target changes. Engine transitions and factory reset notify after application. `assetId` is omitted for engine-wide changes; no synthetic asset ID is used. Rejections and unchanged scheduler controls emit no resync.

`asset-controls.ts` builds `controls` and `parameters` from the model and current runtime node for both HTTP detail and runtime snapshots. Controls list only writable unbound variables, methods with runtime actions, and model faults. Parameter entries carry their current value, type, unit, numeric limits and `settable` flag.

`invokeMethod(assetId, method, args?)` validates asset, model, method and typed args, then runs the declared runtime action: `set-members`, `set-parameters` (atomic batch validation; nothing commits if one write is invalid), `clear-faults`, `reset-lifecycle` (maintenance; emits `asset:maintenance` with `reason: manual`; built-ins expose it as `Maintain`). `int` parameters need integer-capable argument types. Admin HTTP commands and OPC UA method calls share this one path; adapters never implement asset behavior. A stopped asset stays in the graph and adapters keep publishing; downstream members follow on later ticks. Failure paths also return outputs so MQTT can report `accepted=false`.

## Content resolution

`ContentCatalog` resolves template bundles in order: cwd (exactly one root `*.miravo.yaml` plus sibling `*.asset.yaml`) > personal `~/.miravo/templates/<bundle>/` > namespace `~/.miravo/templates/<namespace>/<bundle>/` > builtin (`@miravo/content`). Home: constructor `miravoHome`, then `MIRAVO_HOME`, then `~/.miravo/`. Inside a bundle, model references resolve to sibling `.asset.yaml` first, then the shared built-in model catalog. Built-in bundles contain only their root `.miravo.yaml`. Discovery is ENOENT-safe.

Built-in catalog and per-model reference: `docs/wiki/05-builtin-asset-models-and-templates.md`.

Template `settings.random_faults` (default `true`): when `false`, fault triggers without a `condition` never fire for that template's assets (`AssetNode.randomFaults`, set per template via `AssetRuntime.setTemplateRandomFaults` at load); conditional triggers and inject still work. Template `settings.limits`: `max_members_per_model` (default 1000) and `max_asset_count` (per-assignment count cap, runtime spawn cap, warning threshold). Template parameter overrides are finite numbers only; `int` parameters must be safe integers (variation rounds them).

## Persistence

`state-persistence.ts` writes `${MIRAVO_HOME}/state/{factoryName}.json`; schema in `shared/schemas/persistence.ts`.

- Version 3 saves the loaded templates (`templates`: id, name, entry path, entry hash) plus the assets; each asset names its `templateId` (none for standalone spawns). Older versions are quarantined as `.corrupt` (clean break).
- A valid snapshot owns the template set on startup. Each saved template is matched (`matchSavedTemplates`): `unchanged` (same file, same hash; a boot `-t` copy must come from the same file) reloads from its saved `idFloors` (the counter each generated-id prefix started from at load, so a standalone spawn that took the prefix first cannot shift its ids; a boot `-t` copy loaded from other floors reloads) and restores saved asset state; `changed` loads fresh and emits `engine:template-state-discarded`; a file that now resolves to a different template id (event `loadedAs`), or whose entry hash read at load differs from the matched one, is also discarded and loaded fresh; a saved template whose id another file already holds (e.g. an earlier entry reloaded under it) is discarded, never restored onto that file; `not-found` is dropped and emits it. Boot `-t` templates not in the snapshot stay fresh. Standalone assets restore as saved.
- Restores exact identity: `id`, `browsePath`, `operatingHours`, `lifecycleStage`, `activeFaults`, `faultState` (timers incl. onset, precursor, recovering), `observationState`, `templateId`, input bindings; `lifecycleState` (`stageStartHours`, `lastMaintenanceHours`). Spawn counters advance past restored numeric suffixes. `faultState`/`observationState` default `{}` for older snapshots. Line counters, RNG state and generator closure state are not persisted.
- Writes are debounced and serialized through one async chain. `clear()` cancels pending saves; `resetFactory` clears assets, templates and failed adapter restores, then flushes the empty factory, so a restart stays empty (except stateless `skipSave`, below). A reset issued while `start()` restores waits for startup to settle, so the restore cannot undo it. A reset while persistence is disabled (no start, or a start that failed before saving began) deletes the snapshot instead; once saving began, even a later startup failure keeps the flushed empty factory. Whether a reset flushes or deletes is decided when it begins, so a `stop()` that disables saving mid-flush cannot delete the reset state. A reset whose flush (or delete) fails returns a failed `CommandResult` naming the snapshot path; the old snapshot stays. An engine with `skipSave` (`start --template none`, stateless) neither writes nor deletes on reset. On restore, a loaded template (e.g. boot `-t`) that defines an ID a saved standalone asset or a different saved template owns is unloaded with a warning (same template id or same file is the normal union and stays); saved assets win. A saved template reload recreates every asset its file defines, including ones removed since, so when it fails on a duplicate ID held by a boot template, that boot template is unloaded with the same warning and the reload retried. `flush()` always writes, even with no pending timer.
- Adapter config on disk and in `/state` (`secret-config.ts`) is a fail-closed allow-list per built-in adapter; unknown keys and unknown adapters persist and expose no config (name and `enabled` only). Allowed: mqtt `embedded`, `port`, `host`, `retain`, `payload`, `metadata`, `drain_budget`, `batch_size`, `broker_concurrency`, `factoryName`, `reconnect{maxAttempts,initialDelayMs,maxDelayMs}`, `rbe{enabled,deadband}`; opcua `port`, `host`, `security`, `write_budget`, `factoryName`, `buildInfo{productName}`; modbus `port`, `host`; s7 `port`, `host`, `mappingId`; sparkplug `groupId`, `edgeNodeId`, `primaryHostId`, `embedded`, `port`, `host` (external URL/credentials use the same secret rules with `MIRAVO_SPARKPLUG_*`); plus `name`/`enabled`. Nested objects keep only their listed primitive subkeys. MQTT `password` and `username` are never persisted or exposed; `external` is saved and exposed as scheme + host + path only (userinfo, query and fragment dropped; an unparsable URL is dropped). Dropped secrets are recorded as `secretPaths` (`username`, `password`, `external` when the saved URL differs from the original, `external.credentials` when it carried userinfo) on the persisted adapter entry. Restore (`restoreConfig`) layers the allow-listed persisted config over the boot defaults (`MIRAVO_MQTT_USERNAME`/`MIRAVO_MQTT_PASSWORD`/`MIRAVO_MQTT_URL`/template), ignoring any other persisted key, and refuses to enable the adapter (warn, continue) when a recorded `username`/`password` is absent from the defaults or any saved `external` (kept or recorded as dropped) has no boot default with the same scheme, host and path (a dropped URL with no saved scheme, host and path never matches), or a recorded `external.credentials` meets a boot URL with no userinfo (the warning says `needs external credentials`); a matching boot URL is used in full, credentials included. An opaque URL with no host (`mqtt:user:pw@broker`) is dropped. Unknown adapters restore from their defaults alone. `PersistedStateSchema` rejects duplicate adapter names (the file is quarantined as `.corrupt`). The failed names reach `beforeRun` as `failedAdapterRestores` and the CLI boot plans leave them off unless the user passed an explicit protocol flag; the failed entry is carried forward with its saved enabled/disabled state in later saves (until `clear()`, which also drops it and suppresses the stop-time flush) until the adapter is enabled again or disabled explicitly (`disableAdapter` on an already-disabled adapter still emits `adapter:disabled`, which drops the entry). Adapter endpoints in `/state` are scheme + host + path only.
- Boot state is flushed right after restore/reset and `beforeRun`, so an early crash does not lose the asset/template/adapter set.

## Invariants

1. Member map order = processing order. Same-substep `input.member` references to later members are rejected by `compileModel()`; `previous_member` is the exception.
2. Never use `Math.random()` or `Date.now()`. Randomness via `SeededRNG`; time is `simulationTime`.
3. RNG fork order matters: different spawn order = different child RNGs = different factory.
4. Zod schema is the type source of truth. Never define types separately.
5. `AssetGraph` is the single source of truth for member values.
6. `tick:complete` carries `graph` (structure, seeding) and `delta` (only members whose value or quality changed; timestamp-only refreshes produce no entry).
7. `writeMemberValue()` is the canonical write. It compares value against `previousMembers` (catches out-of-band writes) and quality against `node.members` (only the scheduler changes quality); unchanged writes keep the existing `MemberValue` and timestamp.
8. Snapshots are immutable by contract. `memberDefs`/`methodDefs` pass by reference; `AssetNode.parameters` is `Readonly` and copy-on-write (`setParameter` replaces the object), so snapshots share it without per-tick cloning. Fault-free assets share a frozen `EMPTY_FAULTS`. The scheduler reuses per-asset `previousMembers` and one `inTickMemberValues` map (cleared between assets) to avoid cross-asset leakage. `previousMembers` is excluded from snapshots.
9. Parameters are snapshotted once per tick so all members see one parameter set.
10. Executable methods mutate state only through the engine.
11. Units must come from the shared vocabulary so UI, MQTT metadata and OPC UA stay aligned.

## Tests

- Unit tests sit beside sources (`*.test.ts`); `simulated-time.test.ts` covers acceleration invariance, `line/*.test.ts` covers order invariance, conservation and precedence.
- Physical validation: `tests/validation/engine/` (tick pipeline, observation, ramps) and `tests/validation/physical/*-realism.test.ts` (one per built-in model; steady state, dynamics, faults, determinism). Public contract bands (e.g. centrifugal pump affinity tolerances): `tests/validation/README.md`.
- Every new test must fail without its fix.

## Where to change things

| Task | Touch |
| --- | --- |
| Add leaf generator | `generator-schemas.ts` (schema in `LeafGeneratorSchema` + `GeneratorSchema`) -> `core/generators/{name}.ts` -> `leaf.ts` |
| Add dynamic generator | `generator-schemas.ts` (`GeneratorSchema` only) -> `core/generators/{name}.ts` (use `resolveInput`) -> `generators/index.ts` |
| Add config field | Zod schema in `shared/schemas/` first |
| Add engine command | `shared/schemas/commands.ts` -> `core/command-executor.ts` switch |
| Add event | `core/event-bus.ts` (`MiravoEvents`) |
| Change tick logic | `scheduler.ts` / `scheduler-helpers.ts` / `asset-evaluator.ts` |
| Change spawning/writes | `asset-runtime.ts` / `asset-runtime-writers.ts` |
| Change lifecycle / faults | `lifecycle.ts` / `fault-engine.ts` |
| Change metrics, state, read models | `engine-introspection.ts` |
| Change persistence | `shared/schemas/persistence.ts` -> `state-persistence.ts` -> `engine.ts` -> `cli/commands/start/index.ts` |
| Add protocol adapter | Implement `ProtocolAdapter` (`start`, `stop`, `onTick(graph)`, `getMetrics`) -> `registerAdapter()` or `registerAvailableAdapter()`; follow `diagrams/08-new-adapter-checklist.md` |
