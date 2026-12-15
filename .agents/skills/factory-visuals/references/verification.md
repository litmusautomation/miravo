# Verifying a floor

The gate a floor passes before it is done, with the scripts that run it. A pass means one complete, clean run on a fresh page load after the last change; any fix restarts the whole gate.

## Setup

- The dev stack serves the floor: `bun run dev` (engine on :8080, Vite on :5173). If it is already running, use it; never start a second engine. Probes need the Vite dev build: `window.__sf` exists only there.
- `GET /api/templates` lists the loaded templates. Load a missing one once (Catalog, or `POST /api/commands {"type":"loadTemplate","templatePath":"<id>"}`), then probe `http://localhost:5173/floor/<id>`. After a content change, restart `bun run dev` (the engine registers models only at start), then load it again.
- Sim speed is engine-wide (`/api/state` `config.timeMultiplier`): a template's own `time_multiplier` does not apply when it loads beside another. Set it with `setSpeed` when you need it, and put it back.
- Probes trigger faults and pause the shared engine. They clear and resume after themselves; if a run dies midway, resume the engine and clear faults by hand.

## Probe runner

```bash
node .agents/skills/factory-visuals/scripts/probe.mjs <template-id> all
```

Prints one JSON report per probe and exits 1 if any reports a problem. `all` is the gate: `ready origin fly overflow freeze remount faults`. Run single probes while iterating; options are in the script header.

| Probe | Proves | Typical cause of a failure |
|---|---|---|
| `ready` | every engine asset of the template has a `[data-asset]` group and an alarm halo; every gauge has a rule driving it (no `[data-unwired]` needle or bar); no notice instead of the floor | resolver returned null, an asset left out of the scene, a machine drawn with `Markup` instead of `AssetMarkup`, a dial or HMI bar drawn with no driver behind it |
| `origin` | no displayed empty path or unplaced particle (they stretch bounds); lists suspects near a layer origin | particle created visible before its first placement; effect path rendered with `d=""` outside `.floor-scene` rules |
| `fly` | fly-to lands each asset centred and unclipped | wrong `plan`, stray geometry inflating bounds, bbox not mapped through a shifted group |
| `overflow` | no sideways page scroll with nothing and with each asset selected | long names or values in the inspector, grid tracks without `minmax(0,1fr)` |
| `freeze` | with the engine paused, two screenshots seconds apart match (a 30 px noise floor) and no visible element changes value | an effect clocked by wall time, a CSS animation on a process element, an ease that keeps running on `dt` instead of the sim-gated `dt`, two parts writing one hook name |
| `remount` | leaving and re-entering the route leaves no extra `[data-rt]` nodes and restarts the runtime | a node created without `make()`, a listener not removed in `dispose` |
| `faults` | each fault of each asset lights its chip and its asset's halo, and both clear | utility not wired into the alarm data, chip list keyed wrong |
| `motion` | changes per asset over `--seconds` (default 60): which assets the runtime moves | read against the truth table: a running pump with 0 changes is a bug, a standby pump with changes is a lie |
| `perf` | frame cost, DOM nodes and `[data-rt]` count every 30 s for 5 min at 5x | pooled particles not reused, nodes appended per event |
| `shots` | PNGs of the page, the fitted floor and each asset after fly-to, into `--out` | (review them; see below) |
| `joints` | contact sheets of every pipe end and bend at about 6x (`window.__sf.joints`), into `--out` | (review them; see below) |

Run `overflow` and `shots` again at phone size: `--width 390 --height 844`.

The freeze probe is the truth rule's tripwire. It saves both screenshots when it fails; open them side by side and find what moved. It shoots the drawing (`.floor-svg`) only: the chrome over it animates on its own (an alarm chip's dot pulses while any fault is active, including the faults the engine raises by itself).

## Visual review

Reasoning about the code does not find visual defects; looking does. After every change:

1. `probe.mjs <id> shots joints` (and `shots` again with `--width 390 --height 844`): the page, the fitted floor, each asset after fly-to, each asset's `-detail.png`, and the joint sheets. Fly-to crops frame machines; only the joint sheets show how pipes meet them.
2. Open every PNG with the Read tool at full size. For every machine in every crop, check each class below and write what you find in a numbered review file (`review-<round>.md`). A crop with no line in the file was not reviewed.
3. Fix, re-shoot, re-review. Done when a complete pass writes no findings.

Defect classes, each one seen on a real floor:

- **Line ends:** every pipe, cable and rail ends on something (a nozzle, flange, basin, outfall, another pipe at a tee); nothing stops in mid air.
- **Supports:** feet, stanchions and brackets touch what they hold; a raised pipe has posts at its height; nothing floats (a handwheel beside its valve instead of on its stem).
- **Joints:** every free pipe end sits on a flange face with its mating flange, square to the nozzle's axis; a riser stands on its valve's flange, not inside it; a bend is round, with no pinch, notch or loop; a tee shows the branch meeting the run, with no seam or crossed outlines.
- **Penetrations:** a pipe enters a vessel through a nozzle; a pipe or shaft into open water ends at the surface (a dimmed stub under the water reads as a ghost); nothing passes through a wall or a machine body.
- **Crossings and z-order:** where pipes cross, one visibly passes over the other; near parts paint over far parts; a pipe over a rim draws in front of the vessel.
- **Effects:** ripples, swirls, streams, bubbles and glints stay on what carries them: on the visible water, under any solid above it (a bridge, a shaft), along the pipe's axis. A stream lands in open water, not against a wall. A glint crossing a pipe's piece boundary stays whole (never clipped by the next piece), and every route whose driving machine runs shows lit glints: list the still routes in-page and match each to a stopped or standby machine.
- **Stray marks:** no lone thin lines, rings or bars without a physical meaning; nothing that reads as a debug box (a bright wireframe cube around a machine).
- **Origins:** each flow leaves where the real machine discharges it (air from the compressor head or receiver, not from the motor's terminal box).
- **Instruments:** every HMI, gauge and sight glass faces the viewer unobstructed and shows live rows. Check it at the whole-floor view in-page: sample a grid over each `.sf-bar-track` and `[data-level]` with `elementFromPoint` and list anything else on top. The camera's sight line rises 1 for every (0.866, 1.5) of ground towards the viewer, so anything taller standing along that ray hides a panel: a header high behind a mezzanine hides low panels in a band in front of it, and a standby unit straight behind its duty unit is never seen. Run that grid after `flyTo` plus two `zoomIn` steps with a 14x14 sample: at fit zoom a 1 px stanchion slips between samples. Stand duty and standby side by side, and move the machine (or route the pipe high, or low under the panel) rather than accept a covered corner.
- **Colour meaning:** red only for alarms, amber for attention, green for running; media keep their `floor.css` colours; water and glowing surfaces stay quieter than the machines.
- **Scale and light:** sizes agree with neighbours and nameplates; light from the same side as the rest of the floor.
- **Motion** (watch it live, 1x and 5x): parts start, stop and hand over smoothly; particles rise from a source (a diffuser grid, a nozzle) rather than sitting scattered.

Watch motion at 1x and after `setSpeed` 5. Open the floor with `bunx agent-browser --session <name> --headed open http://localhost:5173/floor/<id>` and close that session when done. Motion probes after a fresh load need 60 s or more: lines start empty at 1x and look dead before that.

## Tests

- Unit tests (`packages/console/tests/floor-*.test.ts`) import the real layout data (`kitFor(P)`, the layout's own constants, geometry output parsed for hooks) and run many ticks against `FakeFeed` (`floor-fakes.ts`). Copied fixtures drift from the layout and prove nothing.
- Test what can break silently: the role resolver (match, wrong model, missing asset), sims (conservation of parts, no overlap, rates tracking signals, freeze at `dt = 0`), and any pure helper with edge cases.
- Every test change goes through `/test-audit`. Prove each regression test by breaking the production line it guards and watching it fail.
- e2e (`packages/console/e2e/factory-home.spec.ts` pattern) stays read-only against the shared server: open the floor from the Factory card, see the drawing and the inspector. No fault injection in specs.

Commands, one heavy job at a time, under `nice`:

```bash
cd packages/console && nice bun test $(ls tests/*.test.ts)
cd packages/console && nice bun e2e/run.ts factory-home
bun run typecheck --force && bun run lint && bun run knip
```

Never a bare `bun test` at the repo root, never two suites at once, and stop probes and extra browsers as soon as they report.

## Probing traps

- A prod deep link (`/floor/<id>` on :8080) 404s under curl's default `Accept`; send `Accept: text/html` and the SPA fallback serves it. Probes still need the dev build.
- `knip --fix` does not always apply: un-export by hand; kit exports used only through a namespace import need a `@public` tag.
