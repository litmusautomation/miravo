---
name: factory-visuals
description: Build or change a live isometric floor view (`/floor/:templateId`) of a Miravo template in the console: machine drawings, engine-driven motion, alarms and the inspector. Use when adding a floor for a template that has none (backup-power, commercial-building, district-heating, pharma-cleanroom, or a new one), drawing a new machine for a floor, or fixing floor motion, framing, pipework or visuals.
---

# Factory visuals

A floor is a hand-placed isometric drawing of one template that moves only when the engine says so. Two floors in `packages/console/src/floor/layouts/` are the references: `smart-factory/` for a flow line (belts, robots, presses) and `water-treatment/` for a process plant (tanks, basins, pumps and their pipework). The kit, contracts and runtime around them are shared: read the code and extend it, never copy it.

References (read each when its step comes up): [motion](references/motion.md) (step 2), [content](references/content.md) (step 3), [architecture](references/architecture.md) (steps 4 to 7), [machines](references/machines.md) (step 5), [verification](references/verification.md) (steps 5 to 8). Scripts: `scripts/inventory.mjs` (step 1), `scripts/simulate.ts` (step 3), `scripts/probe.mjs` (steps 5 to 8), `scripts/media.mjs` (step 9).

## The truth rule

Every visible motion traces to engine data: station counts, member values, faults, engine state, sim time. Nothing is invented.

- A paused engine freezes the whole floor. A starved or blocked station stands still; a stopped or standby pump does not turn and its pipe carries no flow.
- Physical flow is coherent: a part (or water) is always somewhere real, handed over between belts, robots, presses, pipes and vessels. No teleports, overlaps or clipping.
- Roles resolve to this load's asset ids from the template's structure (flow-line position, or `browsePath` area and line when there is no flow line) plus model. A mismatch renders a notice, never the wrong machines moving.
- The engine itself must be coherent. When live data contradicts physics or the template's own description (pumps run while the tank they fill never fills, a standby unit runs, a flow ignores its rating), the content is wrong: fix the template or model first (step 3). The floor never paints over it.

When a motion you want has no engine signal behind it, drop the motion or add the member to the model in step 3.

## Steps

1. **Inventory.** Read `packages/content/templates/<id>/<id>.miravo.yaml` and every model it uses (`packages/content/models/<model>.asset.yaml`), then sample the live engine: `node .agents/skills/factory-visuals/scripts/inventory.mjs <id> --seconds 60` (longer to cross a schedule step). Done when you hold a role table covering every asset (role, id, model, area/line, display name, nameplate, members and faults you will use) and a list of every place the live data contradicts physics or the template.
2. **Plan.** Write a proposal file: the role table; the truth table (each motion ← its exact member, count or fault, built from [motion](references/motion.md)); a fault-symptom table covering every fault of every model; the floor plan (placements, footprints, pipes or belts, back-to-front order, and its projected aspect: aim near the canvas's, about 1.6:1, by folding a long process into rows rather than one strip); the content fixes step 3 needs; the seams step 4 lifts; open questions. Show it to the user. Done when the user approves it.
3. **Make the engine coherent.** Fix each contradiction from step 1 in content, following [content](references/content.md): template wiring and parameters first, model generators when the model is wrong for every template using it. Judge fixes headless with `scripts/simulate.ts` (the live engine keeps the models it started with until `bun run dev` restarts). Done when two or more seeds over 48 h hold together, every template using a changed model still does, its tests pass the `/test-audit` gate, and the fix is one commit of its own (models, template, tests, docs) when commits are allowed.
4. **Reuse or extend the shared floor.** Read [architecture](references/architecture.md): a floor is one entry (layout, resolver, things, caption, composition) on shared page, loop and drivers. Where your floor needs something smart-factory still holds one-of-each (a machine's motion, a status rule, a panel), move it into the shared layer and switch smart-factory to it. Done when smart-factory's probes, console unit tests and e2e still pass and its before/after screenshots, taken in the same engine session, match.
5. **Draw.** Geometry builders, machine components, the layout folder and scene, following [machines](references/machines.md) and `packages/console/DESIGN.md` (dark theme only). Done when the static floor renders framed and in painter's order, every engine asset is a `[data-asset]` group with its alarm halo, `probe.mjs <id> ready origin fly` passes, and the `joints` sheets show every pipe end seated and every bend round.
6. **Animate.** Runtime parts that read only `FloorFeed`, clocked by the runtime's sim-gated `t`, writing through `data-*` hooks, creating nodes with `make()`. Every fault gets its symptom. Done when every row of the truth table moves on the live engine and stops when its signal stops, and `probe.mjs <id> freeze motion` agrees.
7. **Wire the page.** Registry entry, resolver, things, caption and overview panel, the Factory card's Open floor. Done when Open floor shows for this template, a broken resolver shows the mismatch notice, and smart-factory is unchanged.
8. **Verify and iterate.** The full gate in [verification](references/verification.md): every probe, the screenshot review at desktop and phone size, tests, typecheck, lint, knip. Every fix restarts the gate. Done when one complete pass is clean and you can no longer name a flaw in any crop.
9. **Docs.** The Floor bullet in `docs/wiki/04-cli.md`, `packages/web/src/content/docs/en/console/factory.mdx` and its `fr/` mirror. Shoot the floor's stills with `node .agents/skills/factory-visuals/scripts/media.mjs <id>` (writes `packages/web/public/floors/<id>.webp` and `<id>-floor.webp`; read the script's header for the engine to shoot from), add it to the landing showcase (`floors.items` in `packages/web/src/lib/home.ts`, en and fr) and give its template page an "On the floor" figure (en and fr). Re-shoot a floor whenever its drawing changes. Done when they name the new floor and anything the shared floor gained, and the showcase shows it.

## Working rules

- Obsess over small details. A pixel of clipping, a pipe ending in air, a stray line, a part that hesitates at a hand-over, a halo larger than its machine, a lamp a shade off: each is a defect, found by looking at zoomed screenshots, not by reasoning about the code. Every review round writes its findings down, crop by crop ([verification](references/verification.md#visual-review)); a round with no written findings did not happen.
- A defect is a class, not a spot. When one joint, layer or effect is wrong, re-shoot every joint and crop and fix each instance of the class before reporting back.
- When a part keeps looking wrong after two tunings (a bend radius, an offset), change the design instead: reroute the pipe, move the nozzle, reorder the drawing.
- Report screenshots and open design questions to the caller instead of settling them silently.
- Keep the machine cool: targeted tests only, one heavy job at a time under `nice`, never a bare `bun test` at the repo root. Stop probes and browsers as soon as they report.
