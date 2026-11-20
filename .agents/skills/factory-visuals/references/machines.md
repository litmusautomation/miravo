# Drawing a machine

The recipe for one machine on a floor: its geometry builder, its component, its hooks, and the checks that make it read as the real thing. `geometry/pump.ts` + `machines/centrifugal-pump.tsx` is the smallest complete example; `geometry/press.ts` the richest.

## Before drawing

- **Know the real machine.** Read its `.asset.yaml` (`packages/content/models/`): nameplate parameters (power, flow, volume, diameter) set its size against its neighbours; members say which parts can move; faults say which symptoms you will need to show. A 60,000 L tank is bigger than a 15 kW pump.
- **Reuse first, and know its cost.** `geometry/` already has a centrifugal pump, air compressor, chiller, CNC, press, conveyors, pipes (`pipes.ts`, `util-parts.ts`: flanges, valves), shop props. Extend a builder with a parameter before drawing a near copy; jscpd fails duplicated geometry. The existing builders predate multi-instance floors: they draw at fixed world positions with a fixed pipe medium, and their motion is anchored by constants in `machine-fx.ts`. Reusing one means moving it to a local origin, adding the options you need (scale, medium, mirrored nozzles), and reading its anchors from `data-*`, then switching smart-factory to the result.
- **Size.** The world is in drawing units, not metres (the 15 kW pump base is 96 units, the CNC 74). Pick one reference machine already on a floor and scale the others against it by a physical quantity: vessels by `sqrt(volume)` at a common height, rotating machines by `power^(1/3)`. When nameplate fields contradict each other (a 60,000 L tank of 3 m by 2 m), fix the template parameters in step 3 rather than choosing silently.

## Geometry builder (`geometry/<machine>.ts`)

- Signature `(K: Kit, id: string) => string`, or `(K, id, opts)` when the machine has variants (size, mirrored inlet). Strings of numbers and layout constants only.
- Builders draw around a fixed base point (the pump around `PUMP_LOCAL`). Place each copy with `placeMachine(P, from, to, scale)` (`geometry/place.ts`), as `water-treatment/water-scene.tsx` places six pumps. Runtime parts that read positions then work in the group's local coordinates, and any `getBBox` maps through `getScreenCTM`. Connection points a layout pipes to (a pump's suction face, its riser top) are exported constants of the builder, so routes never re-derive them.
- Colours come from classes, never literals in geometry: tones for solids and lines, pipe media classes in `floor.css` (on the palette tokens of `packages/console/DESIGN.md`) for what a pipe carries. A new medium is a new `floor.css` class.
- Draw with the kit (`K.S`, `K.L`, `K.D`, `K.slab`, `K.cyl`, `K.G.solidOf`/`disc`/`ribsOf` for turned parts, `tube` for pipes) and its tones (solids `hi`, `mid`, `lo`, `faint`; lines add `lit`, `red`, `green`, `blue`). Four-tone shading, painter's order inside the builder: back faces first, near details last.
- Small precise parts sell it: bolts (`K.screws`), flanges, valve handwheels, nameplates, cable glands, drain plugs, guards, anchor bolts at the feet, an HMI (`K.hmi(id, ...)`) or a dial gauge (`K.dial(id, ...)`) where the real machine has one.
- Every part that will move gets a hook and an empty or rest-state geometry (`data-spin`, `data-needle`, `data-surface`, `data-swirl`...; list the taken names as [architecture](architecture.md#runtime-rules) shows before adding one). Name hooks after the part, scope them under the asset group, and read numeric anchors from `data-*` attributes (`nums()`), not from re-derived constants. An effect that draws on a surface gets its own clipped group in the builder (`data-ripples` in an open tank) rather than the asset's overlay layer, which paints over everything.

## Component (`machines/<machine>.tsx`)

```tsx
function CentrifugalPump(props: MachineProps) {
  return <AssetMarkup {...props} draw={pumpSvg} />;
}
```

- `AssetMarkup` adds the contact shadow and the hidden red alarm halo (`[data-alarm=<id>]`) under `plan`, and binds the group to `data-asset=<id>` and `data-intro`. `draw` must be a module-level function.
- Scenery without an engine asset uses `Markup` (or `useMarkup(build)`), with `data` for the hooks the runtime selects by.
- **Markup is injected once.** React re-injects `dangerouslySetInnerHTML` whenever the `{__html}` object changes identity, which replaces every node the runtime holds. `Markup` memoizes the object on the string; keep every builder input stable (module constants, `useMemo`).

## Placing it (`layouts/<template>/`)

- Lay the plant out for the canvas: a long process in one strip projects to a thin diagonal band that fills a quarter of the canvas height. Fold it into rows (a U keeps flow order readable) until `fitProjection` gives an aspect near 1.6:1, and confirm at fit zoom that the floor fills at least 85 % of the canvas width at 1440x900.
- Pipes rise and fall to meet nozzles; stanchions (`PipePost`, with its z) meet the pipe they carry. Every pipe ends at a real destination (a nozzle, a basin, an outfall flange with a direction arrow), never a stub in the air, and never covers an instrument the operator reads (a sight glass, a gauge, an HMI).
- **Pipe joints.** Route every bend so it turns less than about 100° on screen: east then south, or a drop then north, pinches or knots; a long leg between them does not save it. A path that turns back on itself on screen (west, north, then down) crosses itself. Prefer a straight run plus a tee over a bend into a nozzle.
- A shell nozzle points along its pipe: put it where the tank's radius is parallel to the run (east face for an east-west line), never where the pipe meets it off-axis. A free end in a `flanged` layout gets a mating flange; mark open discharges `bare`, and pipes that continue a machine's own stub `fromStub`.
- Tees are automatic: a route ending on another route's leg is a branch. It stops inside the run's wall, and a branch heading away from the camera, up or down is drawn behind the run. Two routes meeting end to end in a line carry straight on with no seam.
- Anything a runtime effect spreads on a water surface (ripples, swirls) lives in a group clipped to the opening it is seen through, and the solid above the water (a shaft) draws after it. A pipe that clears a tank's rim must rank after the tank in `PIPE_DEPTH`, or the tank hides it.
- `plan` is the true footprint: it sizes the shadow, the alarm halo, hit-testing and fly-to. A plan wider than the machine makes the halo glow on empty floor.
- Painter's order in the scene component is back to front by depth; for a row of identical machines, order the placements with `K.byDepth`. A part that rides over another (an arm over a belt) comes after it.
- When something seems to pass through a solid, suspect painter's order and clip paths before dimensions. The smart-factory robot looked like it reached through its tote; the overlay clip was painting the tote's back wall over the arm. Clip only the near walls.
- Keep a layout's files small from the start: placements in `scene.ts`, pipe routes and ports in `routes.ts`, and export only what a second file imports (knip flags the rest).
- `intro` numbers set the build-up order; plinths and pipes rise first.
- Every engine asset of the template is drawn and selectable. Plant equipment that has no engine asset (railings, stairs, a weir, a control room) is scenery: it never animates from invented data.

## Detail pass

Review every machine with the crops and defect classes in [verification](verification.md#visual-review). Beyond those classes: silhouettes read at fit zoom, small parts read at fly-to zoom without aliasing into noise, and HMI labels and values fit their screens at every value width (`--`, `1234.5`).
- **Routes start outside what they feed.** Check every route point against the vessel's footprint: a lead-in that starts inside a tank's radius draws a pipe through its wall (the buffer's return once dropped inside the shell). A line coming from above lands on a roof nozzle (`roof: [x, y]` on a closed tank's nozzle), not a side one.
- **Pipes in one draw slot paint in `routes` order.** Where two lines cross, list the far one first (the supply riser behind the inlet header), or the far pipe paints over the near one and cuts it.
- **A short drop then a turn is a hairpin.** Up then south, or down 18 units then north, folds back on itself; tee off the header at its own height, or step sideways (west then south) before turning.
- **West-then-north needs a climb, not a drop.** A drop between them makes the pipe cross itself on screen; climb to the header's level instead. A service entering a building goes in low on its wall (first floor), never at roof height; a wall entry is a flange disc on the wall with the pipe seated on it, never a flat plate. Route ids are keyed in `composition.ts`: rename a route and its glint speed too. Canopies and porticos stand on posts.

