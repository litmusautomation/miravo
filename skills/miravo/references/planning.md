# Planning: from a vague request to a running factory

Establish what the user wants. Decide everything the request and the catalog let you decide, recommend the rest, and state what you chose in the final answer ([SKILL.md](../SKILL.md#final-answer)). Do not ask for confirmation of choices you can make yourself.

## Decide in this order

1. **Choose by behavior.** Use `miravo templates list` for a plant or `miravo models list --json` for equipment. Filter to likely candidates and run `miravo models inspect <model> --json` only for those. Reuse results for the same catalog and version. Compare units, capacity, operating range, input ports, time constants, control modes, failures and protocol coverage. Use the installed catalog as the inventory. For unfamiliar equipment, verify important assumptions against a nameplate, manual or process description.

   Check the physical limits. A hot-water boiler cannot supply steam. An industrial chiller with a 5 °C minimum setpoint cannot represent subzero glycol by renaming the output. A drive only changes pump performance if the pump consumes the drive speed. For a water-cooled chiller, bind condenser inlet temperature to tower supply and include both the cooling load and compressor power in the tower's heat rejection.
2. **Choose the least work that preserves the behavior.** Run a matching built-in as shipped. Fork a different layout with `miravo init <name> --from <id>`. Extend the model below when its dynamics need changing. Otherwise scaffold the missing machine with `miravo models add <name> --in <bundle> --kind <rotating|thermal|packaging>`. Name the important simplification and how it affects the user's measurement.
3. **Trace the process.** For a plant, follow material from intake through storage, transfer, processing and dispatch. Separate equipment that can fail or stop independently. Bind actual consumers to driving utilities and return demand or load where supported. For a single equipment request stay scoped. Use [plant flows](production-lines.md#plant-flows-lots-pools-holds) for material splits, pools and shared buffers. Use `pipes:` only to draw a connection.

   **Brewery example.** “Simulate a small brewery: brew beer, then bottle and pack it; I need OPC UA.” → grain silo, transfer conveyor, mash tun, lauter tun, boil kettle, wort heat exchanger, fermenter, bright beer tank, filler, capper, labeler, packer, steam boiler, glycol chiller and air compressor: one asset each, not two stages. Give the equipment stuck-mash, fouled-exchanger, filler-jam and compressor-trip faults. Bind fermenter cooling demand to the chiller and chilled supply back: cooling loss must raise fermentation temperature. For two fermenters sharing wort, use a plant flow when their lot counts and dwell matter. Otherwise declare the physical connections with `pipes:` and report that they do not move material. Adapt the equipment to the actual process.
4. **Apply the defaults below silently**, then run. Keep consequential assumptions to one handoff line.
5. **Ask when the intent is genuinely unclear**: the request is ambiguous in a way that changes what you would build or measure (e.g. "simulate my plant" with no industry, process or protocol hint; two very different readings of the goal). Ask one plain question with your recommendation and consequences before building, then stop ("Water plant or packaging line? I suggest water-treatment because ..."). If no user can answer (CI, a non-interactive run), pick the closest reading, say so, and make it easy to change.

## Defaults

| Slot | Default |
|---|---|
| Shape | Use process order and group production and utilities by role. Assign stable IDs such as `pump-001` and human-readable names. Model a simple line with `flow` or tracked pieces, holds and shared buffers with `flows`. |
| Cycle / buffers | For a synthetic line demo, try 10 s cycles and 5 places with 1–2 pieces initially. For physical rates use the process capacity. Tracked serial flows must start empty. |
| Shifts | None (always scheduled). Add only when OEE availability or shifts are requested |
| Faults | Named downtime causes per equipment plus one plant signature failure; stop faults on production stations. Inject-only: `settings: { random_faults: false }` in the template (condition-triggered faults still fire; `inject` always works); random faults only when asked |
| Wear | On new wearing assets set `starting_hours` within the intended stage. Model gradual wear with a precursor and recovery with a supported maintenance action. Preserve deliberately aged machines in existing plants. |
| Protocols | Keep the requested built-in's defaults unless isolation is required. For custom requests enable the needed listeners and check per-asset scope. A dashboard name alone does not identify its data source. Ask which input it uses if that changes the handoff. |
| Ports | First start: `--auto-ports`. Restarts: explicitly reuse every enabled listener's port from that first ready JSON result |
| Speed | Keep the user's speed. Use 1× for client timing and accelerate isolated physics checks only. |
| Seed | Fixed (`--seed 42`) whenever the user wants repeatability, CI or a demo; otherwise leave default |
| Naming | Flat `namespace.prefix` from the factory name; ISA-95 `enterprise`/`site` only if the user gave them |
| Location | Personal bundle via `miravo init <name>` (`$MIRAVO_HOME/templates/<name>`); `init` with no name only when the user wants files in the current directory |

For a realism review, measure cycle, buffer residence, utilization and failure response before proposing changes. Prefer actual process specifications. See [line sizing](production-lines.md#template-shape) and [balance checks](verify.md#realism-and-longer-runs).

## Fork and override a built-in model

Only to change behavior (a time constant, a missing input), never to silence faults. Report changes in the final answer's outcome when they affect what the user does next: file, what, why.

```bash
miravo init my-plant                                   # prints the entry file path
miravo models add my-chiller --in my-plant --from industrial-chiller   # copies to my-plant/my-chiller.asset.yaml (name rewritten) and registers an assignment
```

Edit the copy (`parameters` defaults and ranges, members, lifecycle). Delete the placeholder assignments `init` wrote and set `id`, `count`, `parameters` on the new one. Reusing the built-in's own name (`add industrial-chiller --in my-plant --from industrial-chiller`) makes the sibling file override the built-in inside this bundle. Validate and lint.

## Check the built-in process before extending it

Use these as experiments on an isolated copy or when requested. On an existing plant record initial control values before an intervention and restore those exact values afterward.

- `proveit-kestrel-pharma` (28 assets): follow the `patch` flow through parallel mixers, timed curing, release and packaging. Reconcile batches, rolls, patches and cartons in consistent units. Initial inventory may already be downstream.
- `smart-factory` (11 assets): use the [tracked machining flow](production-lines.md#trace-individual-pieces) for packed serials and station OEE.
- `water-treatment` (11): compare `transfer_lps` at each receiving tank with the upstream draw. Account for dosing, sludge, leaks and spills. Stop both intake pumps to exhaust storage.
- `commercial-building` (18): change `bms-001.occupancy_override` (0–1, automatic mode is -1). Compare `electric-main.power_kw` with the three floor meters plus `plant-meter`. Check gas against boiler `fuel_flow`.
- `backup-power` (13): write `switchgear-001.grid_available` false, then true. Watch `unserved_kw`, `generation_kw` and `grid_kw` through pickup and retransfer. Automatic generators take dispatch from switchgear, not the local load bank.
- `district-heating` (12): balance boiler heat against customer delivery, losses and changes in pipe and accumulator storage. Loss of circulation delays recovery even after the boiler fires.
- `pharma-cleanroom` (12): compare adjacent pressures from B to C to D to gowning. After a fan outage, verify both particle channels clear, not only room pressure.

## Protocol scope is per asset and area

After upgrading a built-in or changing station membership, inspect live IDs and regenerate client maps and Litmus Edge exports. A retained ID can change model (`test-001`, `pump-003` in water treatment, `accumulator-001`). Added tags can move later Modbus blocks. Use live S7 addresses when the ledger already exists.

An assignment's `protocol_scope` overrides its line, which overrides its area. A listener may be running even when the requested asset is excluded. Check before promising a protocol map:

1. `miravo adapter inspect <mqtt|opcua|modbus|s7> --json` lists exactly what each protocol serves; compare asset ids with what the user needs. Every asset the user needs must appear.
2. To widen: fork the template (`init --from`) and edit `protocol_scope` (`[mqtt, opcua, modbus]`, or remove the key). It may be set on several areas, lines and assignments: widen or remove each one; `protocols:` must declare each adapter.
3. Port flags (`-p`, `--opcua-port`, `--modbus-port`, `--s7-port`) override `protocols.*.port`. Built-in templates may also set `settings.time_multiplier` (`water-treatment` runs 30x) and `settings.seed` (`smart-factory`, `district-heating`, `pharma-cleanroom`): pass `--speed` and `--seed` to control them.


For S7 consumers, declare `protocols.s7` and widen every relevant scope to include `s7`; merely starting its listener does not override template scoping. Inspect actual DB/member addresses, then verify the consumer in classic absolute DB mode using the [S7 guide](https://miravo.litmus.io/docs/protocols/s7).
