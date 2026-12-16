# Production lines

A line is serial 1:1 part flow: unlimited source -> station 1 -> buffer -> station 2 -> ... -> last station -> unlimited sink. No joins, routing, BOMs or component consumption (an "assembly" station does not consume parts); for parallel machines, splits, merges, holds and lots use a plant flow (below). Utilities (chiller, compressor, pump) stay outside `flow`.

## Template shape

```yaml
kind: MiravoTemplate
version: "1"
name: Cell
namespace: { prefix: cell }            # or { enterprise: Acme, site: main }
areas:
  - name: area
    lines:
      - name: line
        assets:
          - { model: stage, id: fill-001 }   # id + count 1 (default) required for stations
          - { model: stage, id: cap-001 }
          - { model: stage, id: pack-001 }
        flow:
          source: unlimited
          stations:
            - { asset: fill-001, ideal_cycle_s: 10, scrap_rate: 0.01, buffer_after: { capacity: 2, initial: 1 } }
            - { asset: cap-001,  ideal_cycle_s: 10, buffer_after: { capacity: 2, initial: 1 } }
            - { asset: pack-001, ideal_cycle_s: 10 }          # last station: no buffer_after
shifts:                                # top level, optional; omit = always scheduled
  start: mon 06:00                     # simulated t=0 (default)
  timezone_offset_h: 0
  pattern:
    - { days: [mon, tue, wed, thu, fri], start: "06:00", end: "14:00", breaks: [{ start: "10:00", minutes: 15 }] }
  changeovers: [{ station: fill-001, every_parts: 500, minutes: 20 }]   # optional resets: [tool_wear_pct] restarts those generated members (tool change)
settings: { seed: 17 }
```

Equal cycle times drain buffer `initial` stock in the first cycle, so they do not show fill-then-block: make upstream stations faster or the buffers bigger for that. A slower station fills the buffer before it and leaves the stations after it waiting at its pace: they stay `running` while it runs and go `starved` only when it stops. A faster station behind a running feed paces itself to the feed while its input buffer is at or below half full and runs at its own speed above half, so buffers settle around half full instead of draining to empty. Sample before injecting.

**Realistic sizing.** Size each buffer from local throughput × intended accumulation time in matching units. At 1.5 parts/s a 30 s hold takes 45 places. For a first sensitivity check try 30–120 s and non-bottleneck stations 5–15% faster. Replace those assumptions when process rates, residence requirements or equipment constraints are known. Compare fill, steady running, an upstream stop and recovery. These guidelines describe simple serial lines. Lot holds and serial tracking have separate rules below.

**Realistic losses.** Distinguish planned changeovers, brief interruptions, derating and rejects. Give stations recognizable causes such as `label_web_break`. Use evidence for rates, durations and recovery. When history is unavailable, label defaults synthetic and keep an injectable cause for a reproducible experiment. Never tune a loss simply to force a preferred OEE.

Rules enforced by `miravo validate`:

- Station `asset` must match a unique assignment `id` with `count: 1` in the same line. Ids are unique across the template and, at runtime, across the factory.
- Every station except the last needs `buffer_after` (`capacity` > 0, `0 <= initial <= capacity`).
- `ideal_cycle_s` > 0. `scrap_rate` in [0,1], default 0. `cycle_cv` in [0,0.5], default 0.02: each part takes `ideal_cycle_s` × (1 + |N(0, cycle_cv)|), never faster than ideal, so performance sits a little under 100% (about 98.4% at 0.02, 96% at 0.05). Set 0 for an exact cycle.
- Optional `minor_stops: { rate_per_hour, mean_s }` (both > 0) on a station: short unplanned stops (jams, misfeeds) while a part is in process, Poisson at `rate_per_hour` of processing time, exponential durations averaging `mean_s`. The station goes `down_unplanned` with `stop_reason: minor_stop`. Deterministic per seed, independent of time acceleration; omitted = none.
- Unknown keys fail (strict schema). Changeover `station` must be a flow station; each name in its `resets` must be a generated member of that station's model (not the lifecycle `hours_member`), else validation fails. Clock values are `HH:MM`.
- Assignments without `id` get generated names (`<templateId>-<model>-001`); give stations explicit ids so faults, status and docs can refer to them. A station `id: press-001` runs as `<templateId>-press-001`; commands accept `press-001` while it is unique.

For independent machines with no material exchange, separate lines are appropriate. When several machines feed a shared conveyor or packer, use a [plant flow](#plant-flows-lots-pools-holds) and a real shared buffer. Matching independent lines' nominal rates cannot propagate shortages or conserve pieces. A scrap-only fault keeps the station running.

## State and precedence

Times in state tables, `time_*_s` and `ideal_cycle_s` are simulated seconds. At `--speed N`, sim/N is an ideal wall-time estimate. Check actual simulation progress.

States: `running 0, idle 1, starved 2, blocked 3, down_planned 4, down_unplanned 5, off_shift 6`. Precedence when several apply: off_shift > down_planned (break, changeover, manual_stop) > down_unplanned (stop-effect fault) > blocked > starved > running. `starved` = input buffer empty and the upstream station not running; an empty buffer behind a running upstream is `running` (waiting at the feed's pace). `idle` only when there is no shift schedule and nothing to do. `stop_reason` carries the fault name, `minor_stop`, `break`, `changeover`, `manual_stop`, `off_shift`, `starved`, `blocked`, or empty.

A station stopped mid-cycle keeps its progress and resumes from there. Scrap leaves the line at the station (not passed downstream). Material is conserved.

The engine writes the asset's `run_command` (if its model has a writable Boolean `run_command`) to false whenever the station is not running. An explicit user write of `run_command = false` shows as `down_planned` / `manual_stop`.

## Fault effects on production (asset model)

```yaml
faults:
  - name: jam
    production_effect: stop            # or { derate: 0.5 } (cycle time / 0.5), or { scrap: 0.3 } (added scrap probability)
    trigger: { rate_per_hour: 0 }      # 0 = only via `miravo inject`
    effects: {}                        # no duration_s anywhere = stays until cleared
```

Duration rules are in authoring.md: without `duration_s`, the fault has no effect timeout. Check for `maintenance.repair_after_s`, service or explicit clearing first. `production_effect` does not extend it, and a stop ends with the fault. The CLI warns and exits successfully if the fault is already inactive. Verify the current state before claiming recovery. Built-in stop faults carry `duration_s` (for example `bearing_failure`, 300 s) and self-clear.

**Upstream upsets.** To make a utility degrade a station (the dry room's dew point, the chiller's supply temperature, the air header): bind the port, mirror it into a member (`expression: "$port.room_dew_point"`), and give the station a condition fault on that member with a fast rate and a short effect duration, e.g. `trigger: { condition: "drive_load > 5 AND room_dew_point_in > -35", rate_per_hour: 3600 }` (lint wants an operating guard first), `production_effect: { scrap: 0.2 }` (or `stop` past a harder limit), `effects: { moisture_ppm: { offset: 40, duration_s: 60 } }`. While the condition holds the fault re-fires as each run ends, so the station stays degraded; it recovers within one duration of the utility recovering. Break the utility, never the station, to show it. For a hard stop (`production_effect: stop`), guard on a member the stop does not zero: a stopped station's `run_command` goes false, so a guard on its own speed or load clears the condition and the station flaps. Guard on the utility side instead, with a member lint accepts as a guard (a guard-word name such as `oil_flow` or `heat_load_kw`, mirrored from the utility's port): `oil_flow > 1 AND bake_zone_temp < 205`, and the station restarts by itself once the utility recovers past the limit.

`derate` factors multiply. Scrap probability = clamp(station `scrap_rate` + lifecycle stage `scrap_rate_add` + fault `scrap` additions, 0, 1). Set `lifecycle.running_member` so wear advances only while the station runs.

Built-in models with a `stop` fault: `belt-conveyor` (`bearing_failure`), `hydraulic-press`, `cnc-spindle`, `industrial-robot` (`gripper_misgrip`, `collision_stop`). Confirm with `miravo models inspect <model> --json`. This minimal `stage` model validates, runs and stops under `inject` / `--clear`; a machine that wears also needs the lifecycle, `Maintain` and main wear-failure precursor from [authoring.md](authoring.md):

```yaml
# stage.asset.yaml, next to the template
schema_version: "2"
model:
  name: stage
  namespace: com.example.line
  description: "Minimal line station"
members:
  run_command:
    kind: variable
    data_type: Boolean
    access: readwrite
    default: true
faults:
  - name: jam
    production_effect: stop
    trigger: { rate_per_hour: 0 }
    effects: {}
```

## Signals the engine injects per station (never declare these)

`state` (UInt16), `state_label`, `stop_reason`, `run_id` (String), `good_count`, `scrap_count` (UInt32, wrap at 2^32), `ideal_cycle_time`, `actual_cycle_time` (Double, seconds; actual = last completed cycle including interruptions and its `cycle_cv` spread), `time_running_s`, `time_idle_s`, `time_starved_s`, `time_blocked_s`, `time_down_planned_s`, `time_down_unplanned_s`, `time_off_shift_s`, `scheduled_time_s` (planned production time: excludes `off_shift` and shift `break`; changeover, manual stop, faults, blocked, starved stay in; `time_down_planned_s` still includes breaks).

Redeclaring any of these in a station model fails validation. Machine-level `part_count`, `cycle_time`, `cycle_count` and `availability_state` do not exist on station models.

`run_id` is per line, a new UUID on start, reset, reload and restart; counters restart at 0 and are never persisted. Do not mix samples across `run_id`s.

## Plant flows (lots, pools, holds)

Top-level `flows:` is opt-in and separate from line `flow`. Use it for parallel machines, splits/merges, timed holds (curing, proofing) and lab release; not for serial joins, BOMs or ERP records. A template without `flows` is unchanged, and line stations keep only the production members above.

```yaml
flows:
  - name: patch
    products: [{ code: pain, id: 1, name: Pain patch, lot_prefix: PN }]   # id: numeric twin for Modbus; prefix 1-8 of A-Z0-9
    schedule: [{ product: pain, lots: 4, clean_min: 30 }]                 # rotation repeats; clean_min = sanitation owed after the run
    stages:
      - { id: coat, mode: batch, stations: [coater-001], unit: roll, cycle_s: 1800, emit: 1 }   # exactly one source: no `from`
      - { id: cure, mode: hold, stations: [cure-a-001], from: [coat], unit: roll, dwell_s: 172800, capacity: 12,
          buffer: { capacity: 12 }, seed: { lots: 4, units_per_lot: 2 } }
      - { id: cut, mode: rate, stations: [cutter-001], from: [cure], unit: patch, rate_per_min: 335, take: 1, emit: 4000,
          buffer: { capacity: 20, expiry_s: 604800 }, scrap_rate: 0.01 }
      - { id: pouch, mode: batch, stations: [pouch-001, pouch-002], from: [cut], unit: pouch, cycle_s: 1, take: 3, emit: 3,
          buffer: { capacity: 4000 }, release: { after_stage: cut, tests: 6, fail_rate: 0.01, review_s: 14400 } }
```

Rules (`validate`, strict schema):

- Stations are explicit ids with `count: 1`, each in one stage of one flow and no line `flow`. A `batch` stage with several stations is a parallel pool on one buffer; a `rate` stage has exactly one station (validation rejects more): model parallel rate lines as sibling stages with the same `from`. Each handoff goes to the eligible sibling with the most free buffer space. A rate stage hands off one unit at a time, so a lot can span siblings. A `hold` has exactly one station (the room) and is never the source. At least two stages; `from` forms a DAG with exactly one source.
- Every non-source stage needs `buffer.capacity` (input units; a batch buffer must hold at least `take`). `take`/`emit` default 1: a cycle takes `take` input units of one lot and emits `emit` output units. `scrap_rate` default 0.
- `batch`: `cycle_s`, `cycle_cv` (default 0.02). `rate`: `rate_per_min` in output units, input consumed at rate x take / emit. `hold`: `dwell_s`, `capacity`, optional `seed` and `control`; lots leave FIFO no sooner than `dwell_s` of qualifying cure after entry, ignore shifts and breaks, skip sanitation. `control: { faults: [...], member: <alarm>, max_excursion_s: 1800 }` counts cure only while the room runs, none of the listed faults is active and the alarm member is off; a longer excursion flags the lot and QA rejects it at its decision. Fault and alarm names are checked against the room's model at load; an unreadable alarm counts as out of control. A `rate` stage may add (as the last stage of the flow, nothing may follow) `trailer: { dock_s, swap_s, door_s, destinations: [{ id, weight }] }` (a loading dock: consumes only with a trailer docked and the door open; each trailer ships to one weighted destination).
- `products` on a stage routes only those products there; every scheduled product needs a downstream stage that admits it. Several admitting stages: most free buffer space wins, then declaration order. No room: `blocked`.
- `buffer.seed` (`lots`, `units_per_lot`, must fit the buffer) and hold `seed` start the plant loaded, so downstream machines run from the first minute. Hold seeds get ages spread over [0, `dwell_s`). Seeded lots number first. Stock seeded downstream of `release.after_stage` starts released for that release stage. It shows `qa_status: released` at the head of its buffer without incrementing `lots_released`. Stock seeded at or upstream of `after_stage` still needs testing.
- `buffer.expiry_s` scraps material that waited longer (pot life), counted from the producing cycle's end (blocked output spoils too, on time even while the producer is off shift) and once, in the consuming stage's first station `scrap_count`. Validation routes only the products that can reach a stage, so product-specific branches are valid; a route around a `release` stage's `after_stage` fails.
- `release` (`after_stage` upstream, `tests` 1-32, `fail_rate`, `review_s`): tests start when `after_stage` finishes the lot; the stage consumes only released runs (`starved` / `qa_hold` meanwhile); QA decides each lot once per release stage and increments `lots_rejected` once for a failed or cure-flagged lot. The stage discards rejected runs at the head. Its buffer always admits finished output for products it accepts, so `capacity` is the planned size, not a limit. For products shared with a cure-controlled hold, use that hold or one of its descendants as `after_stage` so its cure flag is final before the tests.
- Sanitation without `serials`: each lot carries its own entry's `clean_min`. Before starting a different product, a batch or rate station (including the source) cleans for the time owed by the last lot it actually started (`down_planned` / `sanitation`). A schedule boundary alone does not start a clean. Interleaved products at a merge just clean more often. After boot a station compares with the first seeded lot of its own buffer (none: no clean); hold rooms and loading docks never clean. A dock ships only while a trailer is docked and the door is open, a pending case included. Kestrel uses a 45-minute dock time every two hours and 14 weighted destinations. Its stock of 36 released lots of 237 cases ships from the first trailer.
- Lot id `<lot_prefix>-<lot_seq 6 digits>`, `lot_seq` per flow from 1, kept through every stage. `good_count` / `scrap_count` are in the stage's output units; `ideal_cycle_time` = `cycle_s / emit` (batch), `60 / rate_per_min` (rate), `dwell_s` (hold). Shifts, breaks, `run_command` false and fault `production_effect` work as on lines. Finished work with nothing left to hand off retires even while the station is stopped. Lots and counters are not persisted. Reset, reload and restore seed stock again.

Members added to every flow station: `lot_id`, `lot_seq` (UInt32), `product_code`, `product_id` (UInt16), `lot_count` (UInt32, summed over cycles for batch and rate; head lot quantity in output units for holds; '' / 0 when no lot), `last_lot_id`, `last_lot_count` (the last lot the station closed, even with zero good units; an open lot between cycles is not yet last). Hold: `lots_held`, `units_held`, `oldest_lot_age_h` (wall clock), `oldest_lot_cured_h`, `next_release_h`, `cure_in_control`, `cure_excursion_s`, `lots_flagged`. Stage with `release` (head lot of its buffer): `qa_lot_id`, `qa_status` (`none|pending|released|rejected|awaiting`), `qa_status_code` (none 0, pending 1, released 2, rejected 3, awaiting 4), `lab_tests_passed`, `lab_tests_total`, `lots_released`, `lots_rejected`; last decision, kept until the next: `last_decided_lot_id`, `last_decision_status`, `last_decision_code`, `last_decision_reason`, `last_decision_time`, `last_decision_failed_mask` (bit i set = lab test i + 1 failed). Dock (`trailer`): `trailer_docked`, `loading_open`, `shipment_seq`, `units_staged` (units in its input buffer, QA holds included, rejected lots until removed), and with destinations `last_destination`, `last_destination_id`, `shipped_<id>`. Batch and rate stations also publish `cycle_progress` (batch: elapsed share of the cycle, held while paused, 1 while output waits; rate: share of the current `take` input units consumed), `cycle_length_s`, `cycle_input_units` (batch: input the cycle took, below `take` for a lot's last pack), `cycle_input_gap` (batch: input units short of full packs, nonzero only on the cycle that consumes a short pack of an upstream stage whole, once whichever route it takes: 0.5 for a 6-of-12 carton) and `short_cycles` (UInt32: batch cycles completed below `take` because the lot ran out, counted at completion, rejected packs included; 0 on the source); holds do not. Bind a model input to its own station's member (`cycle_progress: { asset: kettle-01, member: cycle_progress }`) to draw phases from the real cycle; unbound inputs read -1 and the model keeps its own clock. Never declare these in a model. Modbus carries the numeric twins only.

## Trace individual pieces

Commands above 100 times nominal speed stop the station with `overspeed`. A batch or rate flow stage can set `speed: { member: speed_setpoint, nominal: 50.25 }`: its rate (or cycle time) scales by the station's setpoint over `nominal`, so `SetSpeed`/`SetRate` change real output, mid-lot included; near zero the station stops with `stop_reason: zero_speed`. Use a setpoint, never a measured speed gated by `run_command` (it deadlocks at zero).

For any plant flow, bind `power_available: { asset: genset-001, member: grid_closed }` only to a single explicit asset with a Boolean or numeric member. Bad quality, missing readings, false or a value at or below 0.5 prevents production. `off_shift` and `down_planned` take priority over `down_unplanned` with reason `power_loss`. Batch `minor_stops` use positive `rate_per_hour` of processing and positive `mean_s` of downtime.

For one path of individual parts, set `serials: { pieces_per_lot: 500 }` beside `schedule` on a top-level flow. Use 1–10,000 starts per lot, including rejects. Give each stage one distinct station, `mode: batch`, `take: 1`, `emit: 1`. Use whole-piece buffer capacities. Omit seeds, expiry, release, product filters, splits and merges. Only the source changes over on a product change (`clean_min` from the previous product, `down_planned` / `changeover`).

For finite blanks add `stock: { transfer_s: 60 }` only at the serial source. One lot starts available and refills after its last reservation (positive delay up to 86,400 s). Reconcile `stock_received - stock_consumed` against `stock_remaining`. Serial stations accept `shifts.changeovers` with generated member resets. Count good and scrap. Coincident source cleaning and tool changes overlap.

For dimensional checks pair one `machining` stage with one later `inspection` stage. Supply numeric `wear_pct_member`, signed `drift_mm_per_pct`, nonnegative `process_sigma_mm` and one `recipes` entry per product (`product`, positive `nominal_mm` and `tolerance_mm`). Set nonnegative `gauge_sigma_mm` and `recheck_mm` on inspection. A positive recheck band either side of a limit costs one extra cycle. Use the final reading for rejection. Compare `inspection_serial_seq` to the piece under review, not the previous good handoff.

Leave `MIRAVO_ORDER_RELEASE` unset for standalone flows. The [Detroit demo](integrations.md#acmeprecision-detroit-demo-docker-compose) pairs it with `MIRAVO_SERIAL_JOURNAL` to wait for each scheduled lot's release. A restart needs a new release for the new run.

Read `serial_id` and `serial_seq` for current work. Read `last_serial_id`, `last_serial_seq`, `last_serial_lot_id`, `last_serial_lot_seq`, `last_serial_product_code`, `last_serial_product_id` and `last_serial_history` for the last successful handoff. Parse history as JSON. Each step has `station`, `started`, `finished`, `handedOff` (simulated seconds) and `disposition`. Scrap never advances or replaces a successful handoff. Key records by `run_id` and sequence. If a station hands off several pieces in one tick, the snapshot shows only the last one. The in-process `flow:serial` event includes every outcome, including scrap. CLI snapshots cannot subscribe to this internal bus. For every completion use an absolute private path, e.g. `dir=$(mktemp -d) && MIRAVO_SERIAL_JOURNAL="$dir/serial.sqlite" miravo start -t smart-factory`. New directories use `0700`, new files `0600`. Check existing permissions yourself. Monitor space: 1,048,576 pages, no automatic rotation. Read `completions` by `runId` in `sequence` order. Reconcile the last sequence after a write failure before restarting. Otherwise describe only the pieces actually observed.

Use MQTT or OPC UA for the full history string of the latest successful piece. Modbus exposes numeric sequences and product IDs. S7 reserves the generated `last_serial_history` slot but omits the tag because JSON can exceed `STRING[254]`. Block reads return zeros in those 256 bytes. Writes there fail. Rebuild address maps after switching a line to a tracked flow.

## Removal and reload

Individual flow stations cannot be removed; `miravo unload <template>` or `miravo reset`. A failed load rolls back completely. Station ids already in the factory are rejected ("Station 'x' already belongs to a line"), and so is a second load of the same template.

## Flagship

`miravo start -t smart-factory`: find `machining` in `state.lines`. Station IDs in the snapshot start with `smart-factory-`. In template notation, follow `cnc-001` → `robot-001` → `wash-001` → `press-001` → `test-001` (inspection and marking) → `robot-002` (packing). Buffers hold 10/5/5/5/5 pieces. Two Mon–Fri shifts alternate production of `hub-a` and `hub-b` in lots of 500 attempts. The CNC changes over for 20 minutes while downstream stations drain. Check `smart-factory-robot-002.last_serial_history` for all six steps of the last packed piece, including those before marking. Use `good_count`, not `serial_seq`, for packed output and station OEE.

To interrupt gripping, inject `header_leak` on `air-001`. The receiver buffers a compressor `valve_leak`. Stopping `pump-001` removes coolant circulation; watch the sump warm before the CNC trips. The AMR waits for ten packed parts before moving a tote.
