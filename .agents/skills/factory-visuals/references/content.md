# Making the engine coherent

Step 3 of a floor: fix templates and models until the live data tells a physically coherent story. `packages/content/templates/water-treatment/` is the worked example: a pumped water balance with tank interlocks and real duty/standby pairs, all built from ports.

## Seeing the plant

- **Live:** `scripts/inventory.mjs <id>` shows what the running engine does now (two samples, wall-clock apart). The engine registers models once at start, and `bun --watch` does not watch content YAML: after a model edit the live engine needs a restart of `bun run dev` before a reload shows anything. Unload a template only when you can restart; reloading it against stale models fails on unknown ports and leaves it unloaded.
- **Headless:** `bun .agents/skills/factory-visuals/scripts/simulate.ts <id> --hours 48` boots the template from disk as `miravo start` does and runs hours of sim time in seconds: per asset and member min, mean, max and time at zero, plus a timeline. Use it to tune a content fix, across two or three `--seed`s.
- **Holds together** means: over 48 h no level pins at 0 or 100 %, flows out of one vessel match flows into its neighbours, standby units sit at zero until their duty unit trips, daily schedules show as daily patterns, and the engine logs no errors.

## Contradictions worth hunting

Grep each model's constants against its parameters; a constant that ignores a parameter is the most common bug. Seen so far: a level integrator ignoring `nameplate_volume_l`, pump flow ignoring `rated_flow`, flow noise fixed in absolute units, a pressure band ignoring its setpoint parameters, nameplate dimensions contradicting nameplate volume. Also: a template comment (standby, duty, gravity-fed) that the wiring does not implement, and assets that should exchange flow but share no port.

## Fixing it

- **Template first.** Parameters, explicit `id:`s (ports bind only to explicit ids; keep ids the engine generated before so floors and dashboards keep resolving), and `inputs: { <port>: { asset, member } }` wiring.
- **Coupling patterns** (all in water-treatment): pull-driven chains, where a vessel's inflow is what its upstream's draw port reads (`draw_lps` <- the downstream `inflow_rate`); pumps that fill a tank slow proportionally as it rises (`destination_level_pct`) rather than relay on/off; pumps that draw a tank cut out as it empties (`source_level_pct`); a standby that starts only when its duty unit has a fault and no speed (`standby_unit` + `duty_*` ports, as the pharma chiller pair does).
- **Size for the worst start.** Supply capacity must exceed peak demand including the starting lifecycle derate (a `critical` pump delivers about 85 %). List every nameplate change in the proposal; never change one silently.
- **Model changes reach every template using the model.** `rg -l "model: <name>" packages/content/templates` and run each through `simulate.ts`. Behaviour at default parameters stays identical unless it was equally wrong.

## What a model change touches

- **Members are a wire contract.** Adding or reordering members shifts the committed Modbus register maps and the member counts, guarded by `packages/cli/src/lib/le/litmus-demo-modbus-addresses.test.ts` and `builtin-content.test.ts`. Prefer parameters, input ports and inline generators (`expression`, `weighted-sum` terms with `{ port }` inputs) over new members; add a member only when the value must be published, and update the maps deliberately.
- **Parameter bounds encode assumptions** (a 2 bar minimum blocks a low-pressure blower). Widen them when the physics allows.
- **Fault conditions take numeric literals only**, not `$param`; a fault threshold cannot follow a rescaled band. Report it rather than faking it.
- **Stopped-state contract** (`tests/validation/contracts/stopped-state-contract.test.ts`): every model keeps at least one stop gate, top-level or nested in a sum.
- **Docs:** `docs/wiki/05-builtin-asset-models-and-templates.md`, `skills/miravo/references/authoring.md`, and the model and template pages under `packages/web/src/content/docs/en/(start)/` with their `fr/` mirrors.

## Tests and landing

- A model contract that only broke at non-default parameters gets a non-default case in that model's realism suite (`tests/validation/physical/<model>-realism.test.ts`). Template wiring (balance, standby handover) gets `tests/validation/physical/<template>-*.test.ts` on `bootTemplate`, as `pharma-cleanroom-chiller-standby.test.ts` does.
- Every test goes through `/test-audit`; prove each by reverting the production line it guards and watching it fail.
- Gate: those test files, then `nice bun run test:integration` alone, `bun run typecheck --force`, `bun run lint`, `bun run knip`.
- Land the content fix (models, template, tests, docs) as one commit, separate from floor code.
