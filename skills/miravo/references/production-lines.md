# Production lines

A line is serial 1:1 part flow: unlimited source -> station 1 -> buffer -> station 2 -> ... -> last station -> unlimited sink. No joins, routing, BOMs or component consumption (an "assembly" station does not consume parts). Utilities (chiller, compressor, pump) stay outside `flow`.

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

**Realistic sizing** (for OEE, steady-state or "is this realistic?" runs; a fault demo may keep small buffers). Size `buffer_after.capacity` in seconds of the bottleneck's output: real accumulation conveyors hold 30-120 s of product, so capacity ~ bottleneck rate x 30-120 s (bottleneck 1.5 parts/s -> 45-180), `initial` about half. Keep the industry's real rates (a bottling filler runs 100-600 per minute, so 5 bottles/s -> buffers of 150-600) and scale the buffers to them: never slow the line to keep buffer counts small. When the user asks for realism and a running line's rates or buffers are off, rebuild with real ones instead of only listing limits; follow SKILL.md step 8 for restart consent and reset reporting. Keep every other station only ~5-15% faster than the bottleneck (V-curve), not 20%+: a downstream station that is 5-15% faster runs at the feed's pace and stays `running` (the gap shows as performance below 100%) and its input buffer settles around half full (it refills after a stop, then drains back to half). `starved` means the upstream feed stopped, so a station that flips `starved` <-> `running` in normal running has a stopped or slower feed, not a sizing problem of its own. Sample `state_label` to confirm ([verify.md](verify.md#check-one-signature-failure)).

**Realistic losses** (an OEE demo or a line that should look real). Give each machine its own model or its own fault names, the reasons an OEE dashboard reports (`bottle_infeed_jam`, `label_web_break`, `carton_magazine_empty`), not one shared `jam`. Let them fire on their own at a few per hour with short durations (1-5 min), keeping one stop fault injectable for the demo. Add a frequent short `production_effect: { derate: 0.8-0.95 }` fault per machine so performance sits below 100% as on a real line; `rate_per_hour: 0` everywhere leaves availability and performance at 100% until someone injects.

Rules enforced by `miravo validate`:

- Station `asset` must match a unique assignment `id` with `count: 1` in the same line. Ids are unique across the template and, at runtime, across the factory.
- Every station except the last needs `buffer_after` (`capacity` > 0, `0 <= initial <= capacity`).
- `ideal_cycle_s` > 0. `scrap_rate` in [0,1], default 0. `cycle_cv` in [0,0.5], default 0.02: each part takes `ideal_cycle_s` × (1 + |N(0, cycle_cv)|), never faster than ideal, so performance sits a little under 100% (about 98.4% at 0.02, 96% at 0.05). Set 0 for an exact cycle.
- Optional `minor_stops: { rate_per_hour, mean_s }` (both > 0) on a station: short unplanned stops (jams, misfeeds) while a part is in process, Poisson at `rate_per_hour` of processing time, exponential durations averaging `mean_s`. The station goes `down_unplanned` with `stop_reason: minor_stop`. Deterministic per seed, independent of time acceleration; omitted = none.
- Unknown keys fail (strict schema). Changeover `station` must be a flow station; each name in its `resets` must be a generated member of that station's model (not the lifecycle `hours_member`), else validation fails. Clock values are `HH:MM`.
- Assignments without `id` get generated names (`<templateId>-<model>-001`); give stations explicit ids so faults, status and docs can refer to them. A station `id: press-001` runs as `<templateId>-press-001`; commands accept `press-001` while it is unique.

A line is serial: one station feeds the next. Parallel machines (formation chambers, an oven bank) are one single-station line each, or assets outside any line when they need no production counts. N machines feeding one shared conveyor and packer: give each machine (and its take-out robot) its own line, and the shared tail its own line; counts do not flow between lines, so set the tail's `ideal_cycle_s` to the machines' combined rate (cycle / N) so its counts track theirs. A scrap-only fault (`production_effect: { scrap: ... }`) keeps the station `running`; only `stop` takes it down.

## State and precedence

Times in state tables, `time_*_s` and `ideal_cycle_s` are simulated seconds; at `--speed N`, wall time is sim/N.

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

Duration rules are in authoring.md: with no `duration_s` on any effect the fault lasts until `miravo inject <asset> <fault> --clear`; `production_effect` does not extend it, and a stop ends with the fault. Clearing an already expired fault fails ("Active faults: (none)"). Built-in stop faults carry `duration_s` (for example `bearing_failure`, 300 s) and self-clear.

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

## Removal and reload

Individual flow stations cannot be removed; `miravo unload <template>` or `miravo reset`. A failed load rolls back completely. Station ids already in the factory are rejected ("Station 'x' already belongs to a line"), and so is a second load of the same template.

## Flagship

`miravo start -t smart-factory`: cnc-001 -> robot-001 (industrial-robot unload arm) -> wash-001 (belt-conveyor as transfer) -> press-001 -> test-001 (belt-conveyor as inspection, pass/fail via scrap) -> robot-002 (industrial-robot packing arm); buffers 10/5/5/5/5; seed 20261004; two Mon-Fri shifts; CNC changeover every 500 parts; chiller, compressor, pump and the tote AMR `amr-001` as utilities. Both arms take vacuum from `compressor-001`, so a compressor `valve_leak` stops them as well as the press. No dedicated wash or metrology physics.
