# Motion from engine truth

How each kind of floor motion maps to engine data, so the truth table of a new floor (SKILL.md step 2) is built from known patterns. Every row of a truth table names one signal from `FloorFeed`; a motion with no row does not ship.

## Two kinds of motion

- **Event motion** follows counts. A station's `good`/`scrap` count steps, and exactly one part leaves it; the part then travels belts, robots and presses as a physical object until the next station takes it. Because counts arrive faster at higher sim speed, event motion speeds up with it; `press-cell.ts` paces strokes (`pace(simSpeed)`) and caps credits (`MAX_DIE_CREDITS`) so a burst never piles parts up or skips a hand-over.
- **Continuous motion** follows member values: a spindle turns at `spindle_speed_feedback`, a pump at `speed_feedback`, glints in a coolant pipe at `coolant_flow_rate`. It shows the physical rate at a legible visual scale (`machine-fx.ts`: `rpm / 1500 * 1.6` turns per second) and does **not** multiply by sim speed: a pump at 1450 rpm looks the same at 1x and 30x. Ease toward the target (`ease(...)`) so a step change spins up instead of jumping.

Both run on the runtime's sim-gated `t` and `dt` (see [architecture.md](architecture.md)), so a paused engine freezes them.

## What stands still

- Engine paused: everything, including particles, glints and idle wobble.
- A station `starved`, `blocked`, `off_shift`, `down`: its parts and mechanism stop; its stack light tells why (`lampOf` in `runtime/status.ts`).
- Rotation follows the member that says the shaft turns, never the command: `speed_feedback` for pumps and motors, `running` for the air compressor (its model reports an unloaded compressor as stopped with 0 A, so its rotor rests while unloaded). When the model and the physical intuition disagree, the floor follows the model; a wrong model is a step 3 fix.
- A machine whose run signal is off (`running = 0`, speed feedback 0, a standby unit): no spin, no flow through it, no steam or mist from it. A duty/standby pair shows exactly which one runs; if the engine runs both, fix the template in step 3.
- A pipe whose driving pump is stopped carries no glints. Direction is source to sink as the template describes it.

## Faults show as their physical symptom

Every fault of every model drawn on the floor gets the alarm halo and chip (shared, automatic; a station's scrap- or derate-only fault gets the amber quality warning instead, see architecture.md) **and** a symptom on the machine while it is active (`runtime/faults.ts`): seal leak drips and a spreading puddle, cavitation bubbles, bearing wear vibration (`shake`), refrigerant hiss, tool breakage sparks, thermal overload heat shimmer. Pick a symptom a technician would recognise; scale it by severity where the model has one. Sensor and transmitter faults have no physical symptom: show them on the instrument (transmitter lamp, the HMI value flagged or `--` on bad quality), never as a change in the process. Use the smart-factory reference only for the shape of a symptom, not for its signal: its air compressor spins whenever `header_pressure > 0`, which a stopped compressor with a charged receiver would get wrong. Symptoms obey the clock too: a paused engine freezes the drip mid-fall.

## Process plants (water, heating, power, cleanroom)

Templates without a flow line move fluid, heat and energy instead of parts. Build their truth table from these patterns, using the members their models actually expose (read each `.asset.yaml`):

| Plant element | Motion | Signal (check the model for the exact member) |
|---|---|---|
| Pump | impeller/coupling spin; glints in its discharge pipe | speed feedback, `running`, flow |
| Tank, basin, clear well | liquid surface height; inflow splash and outflow draw only while those flows are non-zero | `level_percent`, `inflow_rate`, `outflow_rate` |
| Blower / compressor | rotor spin while the motor runs; air glints and basin bubbles only while it delivers air | `running`, `discharge_flow`, `header_pressure` (a load/unload compressor delivers nothing while unloaded) |
| Mixer / motor drive | shaft rotation above the water; surface swirl (the paddle is under water: not drawn) | speed feedback |
| Boiler, heat exchanger | burner flame, flue shimmer, glints in hot and return lines | firing rate, supply/return temperature, flow |
| Generator | engine shake at idle and load, exhaust, breaker state | `running`, load, frequency |
| Cleanroom zone | airflow arrows through filters, door interlock, particle counter | airflow, pressure differential, door state |

- A pipe's glint speed follows the flow member of the asset that drives it; when several pumps feed one header, sum the running ones. Scale glints by flow relative to the driving machine's rated flow (`rated_flow`), and let pipe radius carry the size: a 10 m3/h dosing line at its rating looks as busy as a 150 m3/h main at its rating, but thinner. Mind the units: tank `inflow_rate`/`outflow_rate` are L/s, pump `flow_rate` and `rated_flow` m3/h.
- An HMI bar fills against the machine's nameplate capacity (`rated_flow`, fan speed, design load, firing), so a machine at its design point reads well under full and the amber high state warns only near its limit. A bar against a fixed scale or a ratio-to-target (1.0 on target) shows amber in normal running.
- What fills a vessel and what the vessel reports agree: the tank's `inflow_rate` equals what its feed pumps deliver. If they disagree in the engine, that is a step 3 content fix, not a drawing choice.
- Duty cycles in the model (a motor schedule that stops 15 minutes an hour) are truth too: a probe that lands in the off phase shows no motion. If the cycle contradicts the plant (a flash mixer runs continuously), fix it in step 3.
- Levels move only as fast as the engine changes them. At 1x a 60,000 L tank barely moves: that is the truth, so show the level precisely (a scale, an HMI reading) rather than inventing ripples to look busy.
- A machine's own pipework (drawn inside its geometry, not in the layout's `PipeLayout`) gets glints by exporting `Flow`s with a `group` and drawing an empty `<g data-glints="<group>">` right after each pipe: its glints live there, so the machine parts drawn later in front of the pipe still cover them (the washer's spray loop, `geometry/wash.ts` `washFlows`).
- Water itself is drawn as surfaces and glints, never as particles flying between tanks: fluid stays in pipes and vessels.
- Anything the template describes but no model simulates (a weir, sludge, chemical tote levels) is static scenery.

## Coherence checks

- A part is always somewhere real: no teleports, no two parts in one place (`GAP` on belts), no part inside a machine wall. Hand-overs are visible: the robot closes on the part before it lifts.
- Counts and the floor agree over time: parts out of a station equals its count delta (allowing one in flight). Unit-test it with the real layout data over many ticks (`tests/floor-line.test.ts`).
- Look at 1x and 5x (`setSpeed`): event motion keeps its order at 5x, continuous motion reads the same.
