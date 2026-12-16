# Floor

Seven built-in templates (`smart-factory`, `water-treatment`, `district-heating`, `pharma-cleanroom`, `backup-power`, `commercial-building`, `proveit-kestrel-pharma`) have a hand-built live isometric floor at `/floor/:templateId` in the Console. The [Detroit example](../../examples/miravo-litmus-edge-dfd/README.md) also has a floor at `/floor/acme-detroit`. `resolveDetroit` checks all eleven IDs and models, the ordered six stations of `detroit` and five buffer links. It accepts consistently scoped or bare IDs and either `standby-generator` or legacy `diesel-generator`. The name alone never enables the floor. For other templates, `/floor/:templateId` shows an empty state linking to the template's assets, and Console links use `hasFloor(templateId, assetIds, { assets, lines })`. Built-ins need only a registered ID. Detroit also needs a matching layout in the current snapshot (`packages/console/src/floor/layouts/registry.ts`). Any other plant gets an agent-made live view from the skill's plant kit (`skills/miravo/kit/plant-kit.js` and `plant-kit.css`, hand-written, copied beside a small `view.html` config; see `references/factory-view.md`). The kit lays the plant out from the snapshot (areas as bands, columns in flow order, pipes on shared headers) and draws only engine-reported connections. Console visual rules live in `packages/console/DESIGN.md`.

The asset panel and floor lamps use the same equipment status. The inspector prioritizes model headlines, shows readings for the meter's configured medium and adds net flow, leaks and spills for tanks. On metered tanks it hides `StartFill`, `StopFill` and `SetOutletValvePosition`. Control the connected equipment instead.

- **Detroit.** Start with empty buffers. Follow roughing, finishing, transfer, pressing, inspection and packing alongside the five utilities. `robot-pack.last_serial_history` shows only the latest good pack. To [trace the first pack](../../examples/miravo-litmus-edge-dfd/operations.md#trace-the-first-pack), filter a consistent journal snapshot by the observed station `run_id` (`runId` in SQLite) and select the earliest good packing completion by `sequence`.
- **Smart factory.** Packing follows good pieces, with ten per tote. The outbound lane waits for AMR motion. Read `robot-002.last_serial_history` for the actual station sequence; the animation is not a trace log.
- **Water treatment and district heating.** The dosing skid and thermal accumulator replace the generic pump and tank at the same positions. Pump motion reflects measured delivery.
- **Commercial building.** The floor includes weather, building controls and the six meters. Hydronic branches show each floor's share of delivered coil load.
- **Backup power.** Switchgear status distinguishes grid and island operation. The air receiver connects the compressor to the starting loads.
- **Pharma cleanroom.** Chilled-water routes use pump delivery and `flow_proven` to show which chiller has circulation.

Kestrel's hand-built floor uses flow counters and buffer levels for material movement. It uses `units_held` for curing racks and the dock buffer level for staged cases, including lots awaiting release. The dock counter's `staging_cases` is bound to the same queue (the dock station's `units_staged`).

## External kit behavior

- `MiravoPlant.mount(el, { port, ... })` uses the configured admin port; a page `?port=` overrides it. Neither set: 8080 with connection help. Agents set config, serve the view folder on loopback (`python3 -m http.server 0 --bind 127.0.0.1`, since agent browsers block `file://`) and hand over its `http://127.0.0.1:<port>/view.html` link, which works without a query; the admin server accepts loopback `http` origins for view commands. Without `python3` they fall back to the absolute `file://` link.
- Without `template`, the kit includes every loaded template's assets, areas and connections; snapshots/resyncs add and remove runtime-loaded equipment. A configured id or name keeps a single-template filter. Views live beside their template in `$MIRAVO_HOME/templates/<name>/miravo-view`.
- Equipment follows flow columns within each area. Lines without internal bindings use assignment order for placement only. Parallel lines retain separate rows at the same step; shared downstream equipment follows their declared feeds. Areas pack across wide canvases and down narrow ones in reading order, including after resize. Only engine-reported connections are drawn; `pipes:` stays dotted and labeled “declared, not simulated”. Initial render, Fit and resize center the visible drawing on both axes and use the available space, with small-plant enlargement capped at 1.75×. Names wrap or fit, with full names on hover and in the inspector.
- Alarms and the inspector live in a Details drawer: closed by default (state remembered in browser storage), a badge on the Details button counts active alarms, and selecting equipment opens it. Each active alarm has a Clear button that sends `clearFault` for that exact fault, independent of the inspector `controls` config, and shows a failure message inline.
- Numeric KPI, equipment and inspector text repaints at most once per wall-clock second with the latest exact value. State labels, colors, alarms, flow animation and command results update immediately; every trend sample is retained (up to the existing 600-sample history).
- Loopback `--no-auth` controls work immediately: the snapshot reports `controlTokenRequired: false`, with no token, paste or Connection step. With auth on, disabled controls show one line above them: “Paste Connection JSON to unlock controls”. Pasted tokens are remembered in browser `localStorage` keyed by normalized admin URL. **Forget tokens** removes them. Storage refusal falls back to memory with a panel notice. The server's control token survives restarts in the same home; auth-enabled read-only view tokens still rotate. With auth on, agents copy status JSON directly to the clipboard, never to files, URLs or chat.
- The header always shows a 24 px Miravo mark embedded as a 48 px PNG data URI downscaled from `packages/console/public/miravo-logo.webp` (about 3.6 KB encoded); no extra asset is copied.

For templates without a floor, a request to see the plant builds and opens the kit in that turn; the Console alone is not the view. Plant requests expand into an engineer's equipment list: intake/storage, transfer, process units, driving utilities and separate packaging machines. A two-stage sentence normally needs 5–8 machines. Adding a parallel machine declares `pipes:` from the shared upstream to it and onward to shared downstream equipment. A `pipes:` split is display-only. To move material through a split, use top-level `flows:`. A batch pool can share a buffer, but parallel rate machines need sibling stages.

Decision questions state the recommendation and consequences up front, including counter resets and active-fault clearing on restart. A yes authorizes the stated plan without another consent question. Completed-action answers count every line (including blanks, bullets and code fences) against a 10-line cap before exactly three follow-ups, without section headers or “Things to know” blocks.

The kit's `--miravo-*` token values are synchronized from `packages/shared/src/brand.css` with `bun run gen:skill-theme`. CI runs `bun run gen:skill-theme --check` to catch drift.

```mermaid
flowchart LR
  Y["Model and template files<br/>display, flow, medium, pipes"] --> S["RuntimeSnapshot<br/>assetDetails, LoadedTemplate.pipes, connections"]
  E["Engine ticks"] --> ST["Engine store<br/>assetDetails, lines, timeMultiplier"]
  S --> ST
  ST --> H["Hand-built floor<br/>(seven templates)"]
  H --> R["Layout readings: equipment state and measured flows"]
  R --> L["Scene lamps and routes"]
  R --> I["Asset panel: shared status and model readings"]
  ST --> V["Plant-kit view<br/>responsive area packing; centered Fit<br/>all templates or optional single-template filter"]
```

## Where things live

- **Shared lists** (`packages/shared/src/media.ts`): `MEDIA` and `PORT_FLOWS`. Zod enums for validation are built from them. These lists do not match by name.
- **Format.** Model: `display: { headline? }`, input `flow` and `medium`. Template: asset `display: { name }` (needs an explicit `id`, becomes the node's `displayName` and `assetDetails[].name`, and persists as `displayName`), binding `medium` and `pipe: false`, top-level `pipes`. There is no `display.kind`. Schema errors live in `packages/shared/src/schemas`; the two checks that need the model (a bound `flow` port with no medium, a binding `medium` on a port without `flow`) run beside `validateTemplateInputs` in core, so `lint`, `validate` and `start` report them.
- **Runtime.** The compiled model keeps `display` and each input's `flow` and `medium`. An asset node stores the resolved `display` and the bindings the template gave. Only the template's values are persisted; a restore resolves them against the current model. A spawn that binds a `flow` port with no medium is rejected.
- **Snapshot.** `RuntimeSnapshot.assetDetails[]`: `display: { headline }` (empty when the model declares none), `members[].range` from `eu_range`, `inputs[]` with `flow` and `medium` (`medium` is present whenever `flow` is). `LoadedTemplate.pipes` is `{ from, to, medium }[]` and `LoadedTemplate.connections` is the engine-built connection list (see [`06-admin-http-server.md`](06-admin-http-server.md)). The REST `AssetDetail` lists all configured port bindings in `inputs[].sources` and retains the first in `inputs[].binding`.
- **Console floors** (`packages/console/src/floor/`): see the Floor entry in [`04-cli.md`](04-cli.md) for the layers. A floor reads the engine store (`assetDetails`, `lines`, `timeMultiplier`), never YAML or `/api/state` polling beyond `use-floor-feed.ts`.

## Detroit presenter

The Detroit floor exposes the presenter at `/floor/acme-detroit#presenter` when the authenticated simulator enables it. The console queries the current session and submits actions to `/api/detroit/presenter`. The server owns deadlines, cancellation and simulated repair approval. Changing speed away from 1× interrupts the drill, even briefly. Recovery requires a fresh good pack that passed the affected stations after utility recovery. See the [walkthrough](../../examples/miravo-litmus-edge-dfd/operations.md#present-the-line-in-five-minutes).

## Couplings

A connection is `{ from, to, medium }` in flow direction. It comes from each `inputs[]` entry with `flow` (`in`: bound asset to this asset; `out`: the reverse), in the binding's medium or else the port's, and from each `LoadedTemplate.pipes` entry. A pair of assets, a medium and a direction gives one connection, regardless of its source. A loop is two connections. A binding with `pipe: false` and an input with no `flow` (a signal) give none. Mark `flow` only where the two assets are physically joined.
