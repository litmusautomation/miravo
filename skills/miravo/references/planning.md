# Planning: from a vague request to a running factory

Establish what the user wants. Decide everything the request and the catalog let you decide, recommend the rest, and state what you chose in the final answer ([SKILL.md](../SKILL.md#final-answer)). Do not ask for confirmation of choices you can make yourself.

## Decide in this order

1. **Choose simplest behaviorally correct model — reuse, extend, or author (no user input).** `miravo templates list`, `miravo models list --json`, `miravo models inspect <model> --json`. Reuse when a built-in matches the required behavior (dynamics, units, couplings, ranges, time constants, protocol scope); extend (fork) when the behavior needs a change (time constant, missing input/port, protocol scope); author only when no built-in matches without sacrificing realism. Compare the built-in's members and units with what the real machine reports; reuse only when behavior and units match. Headline tags and names alone do not establish fit. Do targeted research only for unfamiliar equipment (nameplate, drives/consumes, time constants, control logic) — familiar equipment needs no research. If the user says a thing "is not in your catalog" or names a brand, check anyway: `industrial-chiller` (air-cooled by default, water-cooled by binding its `condenser_entering_temp_c` to a cooling tower's `supply_temp`; supply 5 degC or warmer, no glycol below that), `cooling-tower` (condenser-water heat rejection: bind chillers' `cooling_load_kw` + `power_draw` to `load_a..d_kw` with `demand_follow: 1`), `hvac-rtu`, `centrifugal-pump`, `air-compressor`, `diesel-generator`, `storage-tank`, `hot-water-boiler` (hot water 40-100 degC; steam or thermal oil needs your own model), `cnc-spindle`, `hydraulic-press`, `belt-conveyor`, `industrial-robot` (arm or AMR by parameter), `ac-induction-motor`, `heat-substation`, `cleanroom-zone`, `cold-room` (chilled or frozen store with dock doors, frost and defrost), `dry-room` (battery dry room, desiccant wheel, dew point to -60 degC), `variable-frequency-drive` (speed-controlled motor or pump: bind the machine's `drive_speed_rpm` with `drive_follow: 1`; DC bus, heatsink, trips), `flow-control-valve` (control valve, or three-way flow diversion valve with `three_way: 1` and `forward_flow_m3h` / `divert_flow_m3h` / `diverting`; `stroke_time_s` sets the stroke; Cv, characteristic, cavitation, stiction; prefer it to a hand-written valve, fed by a pump's `discharge_pressure`) cover most plants. Built-in plants: `smart-factory` (machining line), `water-treatment`, `commercial-building`, `backup-power`, `district-heating`, `pharma-cleanroom`. Say which closest candidate exists and whether you reused, extended, or authored over it — never reuse or skip a candidate solely because it or the user claims it is or is not in the catalog. Only `smart-factory` has production lines (stations, OEE); every built-in has faults.
2. **Reuse, extend, or author (behavioral fit).** Use a built-in template as is when its behavior fits (`miravo start -t <id>`). Needs a different layout, protocol scope or parameters: extend it (`miravo init <name> --from <id>`). Needs one tweaked machine: extend the model and override it (below). When no built-in fits, scaffold with `miravo models add <name> --in <bundle> --kind <rotating|thermal|packaging>`; rename/tune its ~6 signals and add detail only when asked. Say what you approximated and why reuse or extend would not preserve it. For broad requests ("a brewery"), include the main process and relevant utilities (cooling, steam, compressed air, power) — do not build a fragment. For focused requests ("connect Modbus to my existing pump"), give only the detail the task needs.
3. **List equipment as a plant engineer would.** Expand the process into intake/storage, transfer, every process unit, driving utilities (heat, cooling, air) and separate packaging machines. One machine = one asset; never combine filler + capper or labeler + packer. A two-stage sentence normally needs 5–8 machines. Give each named downtime causes and bind product stages and utility demand/supply where effects must be simulated. For simulated parallel material feeds, use [plant flows](production-lines.md#plant-flows-lots-pools-holds). For display-only connections, use `pipes:` from the shared upstream to each machine and on to downstream equipment. Focused equipment tasks stay scoped; state consequential omissions in the handoff.

   **Brewery example.** “Simulate a small brewery: brew beer, then bottle and pack it; I need OPC UA.” → grain silo, transfer conveyor, mash tun, lauter tun, boil kettle, wort heat exchanger, fermenter, bright beer tank, filler, capper, labeler, packer, steam boiler, glycol chiller and air compressor: one asset each, not two stages. Give the equipment stuck-mash, fouled-exchanger, filler-jam and compressor-trip faults. Bind fermenter cooling demand to the chiller and chilled supply back: cooling loss must raise fermentation temperature. For two fermenters sharing wort, use a plant flow when their lot counts and dwell matter. Otherwise declare the physical connections with `pipes:` and report that they do not move material. Adapt the equipment to the actual process.
4. **Apply the defaults below silently**, then run. Keep consequential assumptions to one handoff line.
5. **Ask when the intent is genuinely unclear**: the request is ambiguous in a way that changes what you would build or measure (e.g. "simulate my plant" with no industry, process or protocol hint; two very different readings of the goal). Ask one plain question with your recommendation and consequences before building, then stop ("Water plant or packaging line? I suggest water-treatment because ..."). If no user can answer (CI, a non-interactive run), pick the closest reading, say so, and make it easy to change.

## Defaults

| Slot | Default |
|---|---|
| Shape | A plant request, even a two-stage sentence: the engineer's equipment list (step 3), grouped into process and utility areas. An explicit equipment-only task stays scoped. Serial lines follow process order. Use `flows:` for simulated splits and `pipes:` for display-only connections. Ids `<abbr>-001`; a display name on every asset |
| Cycle / buffers | `ideal_cycle_s` 10 each (equal unless a bottleneck is requested); `buffer_after` capacity 5, `initial` 1-2 |
| Shifts | None (always scheduled). Add only when OEE availability or shifts are requested |
| Faults | Named downtime causes per equipment plus one plant signature failure; stop faults on production stations. Inject-only: `settings: { random_faults: false }` in the template (condition-triggered faults still fire; `inject` always works); random faults only when asked |
| Wear | Explicit healthy `starting_hours` on every wearing assignment, reused built-ins included; lifecycle and `Maintain` (`reset-lifecycle`) for machines that wear, plus a slow-onset `precursor` on every machine's main wear failure, in the first build |
| Protocols | Enable only the protocols the user named. Remove unwanted template `protocols` entries (fork built-ins if needed) and use supported disable flags: `--no-mqtt`, `--no-sparkplug`, `--no-s7`. A built-in demo keeps its template's protocols. A named tool implies its protocol (Grafana or InfluxDB: MQTT; Ignition or an OPC UA client: OPC UA). If nothing names or implies one and a protocol is needed, ask one question with a recommendation and stop. MQTT fallback and built-in adapter declarations are engine defaults, not permission to enable extra protocols |
| Ports | First start: `--auto-ports`. Restarts: explicitly reuse every enabled listener's port from that first ready JSON result |
| Speed | User's speed (default 1); accelerate checks with `miravo speed <N>`, then restore it |
| Seed | Fixed (`--seed 42`) whenever the user wants repeatability, CI or a demo; otherwise leave default |
| Naming | Flat `namespace.prefix` from the factory name; ISA-95 `enterprise`/`site` only if the user gave them |
| Location | Personal bundle via `miravo init <name>` (`$MIRAVO_HOME/templates/<name>`); `init` with no name only when the user wants files in the current directory |

Small buffers (2-5) propagate faults fast; large buffers hide stops. A slower station paces everything after it with no fault (they stay `running`; `starved` only when it stops). The 5-part, equal-cycle defaults suit fault demos; for OEE or a realistic line size buffers in seconds of bottleneck output (30-120 s) and keep other stations 5-15% faster than the bottleneck ([production-lines.md](production-lines.md)). When the user asks "is this realistic?", check those two and apply the fix rather than only listing them as simplifications.

## Fork and override a built-in model

Only to change behavior (a time constant, a missing input), never to silence faults. Report changes in the final answer's outcome when they affect what the user does next: file, what, why.

```bash
miravo init my-plant                                   # prints the entry file path
miravo models add my-chiller --in my-plant --from industrial-chiller   # copies to my-plant/my-chiller.asset.yaml (name rewritten) and registers an assignment
```

Edit the copy (`parameters` defaults and ranges, members, lifecycle). Delete the placeholder assignments `init` wrote and set `id`, `count`, `parameters` on the new one. Reusing the built-in's own name (`add industrial-chiller --in my-plant --from industrial-chiller`) makes the sibling file override the built-in inside this bundle. Validate and lint.

## Check the built-in process before extending it

- `smart-factory` (11 assets): use the [tracked machining flow](production-lines.md#trace-individual-pieces) for packed serials and station OEE.
- `water-treatment` (11): compare `transfer_lps` at each receiving tank with the upstream draw. Account for dosing, sludge, leaks and spills. Stop both intake pumps to exhaust storage.
- `commercial-building` (18): change `bms-001.occupancy_override` (0–1, restore -1). Compare `electric-main.power_kw` with the three floor meters plus `plant-meter`. Check gas against boiler `fuel_flow`.
- `backup-power` (13): write `switchgear-001.grid_available` false, then true. Watch `unserved_kw`, `generation_kw` and `grid_kw` through pickup and retransfer. Automatic generators take dispatch from switchgear, not the local load bank.
- `district-heating` (12): balance boiler heat against customer delivery, losses and changes in pipe and accumulator storage. Loss of circulation delays recovery even after the boiler fires.
- `pharma-cleanroom` (12): compare adjacent pressures from B to C to D to gowning. After a fan outage, verify both particle channels clear, not only room pressure.

## Protocol scope is per asset and area

After upgrading a built-in or changing station membership, inspect live IDs and regenerate client maps and Litmus Edge exports. A retained ID can change model (`test-001`, `pump-003` in water treatment, `accumulator-001`). Added tags can move later Modbus blocks. Use live S7 addresses when the ledger already exists.

Built-in templates scope protocols per area (`protocol_scope` on area, line or assignment; nearest wins). Example: `commercial-building` serves HVAC, chiller and boiler on OPC UA only, fans on Modbus only, generator and one pump on MQTT only. Never promise a protocol map before checking:

1. `miravo adapter inspect <mqtt|opcua|modbus|s7> --json` lists exactly what each protocol serves; compare asset ids with what the user needs. Every asset the user needs must appear.
2. To widen: fork the template (`init --from`) and edit `protocol_scope` (`[mqtt, opcua, modbus]`, or remove the key). It may be set on several areas, lines and assignments: widen or remove each one; `protocols:` must declare each adapter.
3. Port flags (`-p`, `--opcua-port`, `--modbus-port`, `--s7-port`) override `protocols.*.port`. Built-in templates may also set `settings.time_multiplier` (`water-treatment` runs 30x) and `settings.seed` (`smart-factory`, `district-heating`, `pharma-cleanroom`): pass `--speed` and `--seed` to control them.


For S7 consumers, declare `protocols.s7` and widen every relevant scope to include `s7`; merely starting its listener does not override template scoping. Inspect actual DB/member addresses, then verify the consumer in classic absolute DB mode using the [S7 guide](https://miravo.litmus.io/docs/protocols/s7).
