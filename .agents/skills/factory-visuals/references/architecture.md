# Floor architecture

How a floor is put together and what a template's floor must provide. Read the files named here; this page holds only what the code does not say.

## Layers (`packages/console/src/floor/`)

| Layer | Owns | Rule |
|---|---|---|
| `kit/` | iso projection, solids (slab, cyl, lathe, tube), dots and lines, recurring parts (HMI, andon, dial, plinth, conveyor) | Pure: numbers in, SVG strings out. Byte-identical port of the anatomy kit; change it only to fix a real defect. |
| `geometry/` | one SVG string builder per machine, `(K: Kit, id: string, opts?) => string` | Numbers and layout constants only, never engine or user strings. Emits the `data-*` hooks and anchors the runtime drives. |
| `machines/` | one React component per machine, through `AssetMarkup` / `Markup` | Injects its markup once; see [machines.md](machines.md). |
| `layouts/<template>/` | `scene.ts` (projection `P`, size, placements, painter's order and pipe depth), `routes.ts` (pipe routes and supports, for a plant with much pipework), `<template>-scene.tsx` (the drawing), `assets.ts` (ids, resolver, things), `composition.ts` (runtime parts), `index.ts` (the floor entry) | One folder per template; `smart-factory/` and `water-treatment/` are the references. Each file stays under 500 lines. |
| `runtime/` | the shared loop, clock, view and intro (`index.ts`); machine drivers (`drivers/`); one-of-each effects, sims and renders | Reads only `FloorFeed`; never fetches, never opens sockets, never uses a literal asset id. |
| `ui/` | Line, Inspector, Activity panels, run controls | Shared by every floor. |
| `floor-page.tsx`, `floor-canvas.tsx`, `use-floor-feed.ts` | route, lazy entry loading, mounting, feed | `FloorCanvas` owns the runtime lifecycle and the `window.__sf` dev handle. |

## A floor entry (`layouts/layout.ts`)

A template's floor is one `FloorEntry<Ids>` passed through `defineFloor` and registered in `layouts/registry.ts` (template id → lazy loader). It holds:

- **`layout`**: size, label, kit, pipe flows, the `Scene` component (takes the resolved ids), and `compose`, the floor's runtime composition.
- **`resolve({ template, assets, line })`**: binds the layout's roles to this load's asset ids and returns `pending` (data not here yet), `mismatch` (the template no longer matches the drawing; the page shows the `mismatch` copy) or `ready` with the ids. Flow lines resolve stations by line position plus model; a template without one resolves by `browsePath` (`[enterprise, template, area, line, id]` on every asset summary) plus model, duplicates in id order.
- **`things(ids)`**: every selectable thing in reading order, with display name and kind (`station` or `utility`), each bound to an engine asset.
- **`caption`** and **`mismatch`** copy.

Hit-testing and selection come from `[data-asset]` groups: the smallest group under the pointer wins, `?asset=<key>` holds the selection, and the inspector opens on it.

## Runtime composition and drivers

- **`createFloorRuntime`** (`runtime/index.ts`) runs the shared loop, clock, view and intro, and calls the layout's `compose(scene)` for everything that moves. `layouts/smart-factory/composition.ts` is the example: its line sim and renders, one-of-each effects, and the shared drivers.
- **Machine drivers** (`runtime/drivers/`; `ls` it) animate every drawn instance of one model from that asset's own members, finding instances by the model's hooks inside each `[data-asset]` group and reading anchors and scales from `data-*` attributes and ratings from the asset's own nameplate parameters (`feed.param`, read each frame: parameters arrive with the first data, so a value captured when the composition is built stays 0). Gauges, lamps and glints are shared. Machine screens are instruments (trend, bar, status dot), never text: readable numbers live in the inspector. A machine a second floor reuses gets a driver, and every floor that draws it uses that driver.
- **Status** (`runtime/status.ts`): `assetStatus` takes an explicit basis. Smart-factory reads its utilities by `run_command` (its compressor cycles unloaded and must not read as stopped); the default reads `availability_state`. A trip outranks everything: a fault on an asset without station state, or a stop (or effect-less) fault on a station, reads red `fault`. A station's scrap- or derate-only fault (`FloorFeed.qualityFaults`, from the model's `production_effect` in the asset controls of the runtime snapshot the store holds from connect, so it never flashes red while the asset details load) keeps the station's real state and adds a quality warning: the third status element, the stack's amber lamp blinking beside the state lamp (`createLamps`' `qualityOf`), an amber chip and an amber `quality` pill in the inspector. `FloorFeed.text()` reads string members. `FloorFeed.station()` and `buffers()` read the line summary of the latest `runtime:tick` (the polled state until one lands), so a count and a buffer level always come from the same moment. A composition's gauge rules return `undefined` for a dial or bar they do not drive; the gauge rests at 0 with `data-unwired`, which the `ready` probe reports.
- **Keyboard access**: `ui/machine-keys.tsx` turns the layout's `things` into one tab stop of hidden buttons (arrows move, Enter selects and flies, Esc clears), and the canvas draws a focus ring around the machine's `[data-asset]` groups. Every machine a layout lists in `things` is reachable without extra work; keep its `name` meaningful, since that is what a screen reader announces.
- **Dev handle**: `window.__sf` is the runtime's view plus whatever the composition exposes, plus `select(id)`, `showTag(id)` and `joints` (the layout's pipe ends and bends, from `pipesSvg`). Probes need `view.flyTo`, `view.fit`, `select` and `joints`; expose any state a new part needs probed.
- **Test reach**: console unit tests run without a DOM. Resolver, status and pipe depth are unit-tested (`tests/floor-seams.test.ts`); drivers and renders are covered only by `probe.mjs`, so a floor with several instances of a model must show each one moving on its own signal in the `motion` probe.

## Runtime rules

- **One clock.** The loop advances `clock` by sim-gated `dt` (0 while paused) and hands it to every part as `t`. Clock every effect from that `t`, never from `performance.now()` or `Date.now()`; wall time keeps mist swirling and glints running on a paused engine.
- **One rAF handle.** A hidden tab cancels it; becoming visible restarts it without resyncing. Embedded panes (the Claude Browser pane among them) flip visibility about twice a second, and a resync there wipes every part in flight. Resync only on a real count jump.
- **The runtime owns its nodes.** Create nodes with `make()` (tags `data-rt`); `dispose()` removes every `[data-rt]`. StrictMode and remounts otherwise leave frozen parts on the drawing.
- **Size from the layout.** The view takes `layout.width`/`height`. `svg.viewBox.baseVal` was rewritten by the previous runtime, so the floor lands off-centre when read back.
- **Pool only what an instance can show** (a closed tank gets no surface ripples). **Pooled particles hide with `fade()`** (`display:none` at 0); an unplaced particle sits at its layer origin and stretches the asset's bounds (fly-to, hover tag, hit-test). Empty effect paths hide via `.floor-scene path[d=""]{display:none}`.
- **Hook names are a shared namespace.** Parts select by bare attribute (`[data-bar]`, `[data-needle]`, `[data-spin]`, `[data-alarm]`...), so a new hook that reuses a name gets written by another part every frame. List the taken names before naming one: `rg -o '\[data-[a-z-]+' packages/console/src/floor/runtime packages/console/src/floor/layouts | sort -u`.
- **Throttle the slow layer.** Lamps and buffer slots repaint every `DATA_EVERY_MS` (250 ms), not every frame. `setAttr` touches the DOM only on change.
- **The engine streams changed values only.** A steady member never reaches the store after the first read; `use-floor-feed.ts` seeds members from each asset's detail once, and trends repeat the last sample.

## Page and panels

- The floor entry loads with `use(loadFloor(id))`, never through React Query: the console persists its query cache to sessionStorage as JSON, and a hydrated entry comes back without its functions (`entry.resolve is not a function`). Only serialisable server data goes into queries.
- The page grid stacks below `lg`; every track is `minmax(0,1fr)`. An auto-fill track grows to its content width and pushes the page sideways.
- Caption and alarm chips share one wrapping bar at the top of the canvas, so chips wrap under the caption instead of covering it.
- Inspector trends repeat the last sample for members the engine has stopped streaming, so a flat reading draws a line, not an empty chart.
- The Line panel shows flow-line KPIs; a process plant brings an overview panel built from its areas.
- Dark theme only; tokens and component rules come from `packages/console/DESIGN.md`. Pipe media are `floor.css` classes (`coolant`, `air`, `hyd`, `water`, `dosing`, `sludge`).

## Still one-of-each

The chiller, press, CNC and wash effects, the hiss anchors and the drain in `machine-fx.ts`, `faults.ts` and `machine-data.ts` address smart-factory's single instances by role. A floor that reuses one of those machines first moves it into a driver and switches smart-factory to it in the same change. Smart-factory's probes, unit tests and e2e must stay green, and its before/after screenshots (taken in the same engine session) must match.

## Gate notes

- knip does not count `tests/` as a consumer: a type exported only for test fakes reads as unused. Derive it in the test (`ReturnType<typeof createLineSim>`) instead of exporting it.
