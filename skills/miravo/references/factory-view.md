# Showing the factory

Choose one of two ways to show a running factory:

- **Built-in templates** (`smart-factory`, `water-treatment`, `district-heating`, `pharma-cleanroom`, `backup-power`, `commercial-building`, `proveit-kestrel-pharma`) have a hand-drawn live floor in the console: `http://127.0.0.1:<admin-port>/floor/<templateId>`. Give that link.
- **Detroit Compose example**: when **Open floor** is available, open `/floor/acme-detroit`. The floor checks the equipment and line layout. Read `robot-pack.last_serial_history` for the latest good pack only. For the first pack, use the [run-scoped journal query](https://github.com/litmusautomation/miravo/blob/main/examples/miravo-litmus-edge-dfd/operations.md#trace-the-first-pack) with the observed station `run_id` and a consistent snapshot. If unavailable, report the trace as unverified. Never stop or restart the plant for a trace.
- **Every other template** gets a plant-kit view only when the user asks to see or watch it.

Keep the factory running while anyone watches ([Change and preserve](../SKILL.md#change-and-preserve)). For a template without a floor, “can I see it / show me” means build and open the kit in this turn; Console alone or a follow-up offer does not fulfill the request.

## The kit

[kit/plant-kit.js](../kit/plant-kit.js) and [kit/plant-kit.css](../kit/plant-kit.css) draw any running factory as a live 2D process schematic: areas as bands, equipment in flow order with symbols, pipes colored by medium with headers for shared lines, a KPI strip, and a Details drawer (closed by default, badge counts active alarms, opens when equipment is selected) with alarms and an inspector of live values, trends since the page opened, and controls. Fit centers the visible drawing on both axes, enlarges small plants up to 1.75×, and repacks areas across wide canvases or down narrow ones on resize. Labels stay readable; the kit includes the Miravo mark and a "Powered by Miravo" credit in the legend, reconnects, truthful connection states and authoritative command results. Numeric readouts show the latest value at most once a second; states, alarms and trend samples stay immediate. Do not read or edit them; copy them, credit included.

1. Create `$MIRAVO_HOME/templates/<name>/miravo-view` beside the template, not in the working directory, and copy both kit files into it.
2. Write `miravo-view/view.html` from the closest example: [examples/water-treatment.html](../examples/water-treatment.html) (continuous process) or [examples/smart-factory.html](../examples/smart-factory.html) (discrete line). Keep the page to the mount call and its config.
3. Set `port: <admin-port>` in the mount config from the first start's `adminUrl`. Serve the folder on loopback in the background (browsers, agents' included, block `file://` pages), then read the port it prints:
   ```bash
   python3 -u -m http.server 0 --bind 127.0.0.1 --directory "${MIRAVO_HOME:-$HOME/.miravo}/templates/<name>/miravo-view"
   ```
   Open `http://127.0.0.1:<served-port>/view.html` once: in your own browser if you have one, and then nowhere else; only without one, use `open` (macOS), `xdg-open` (Linux) or `start` (Windows). Keep the server running while the factory runs and reuse it for later changes; stop it with the factory. No `python3`: open the absolute `file://` link built from `realpath` with `open`, `xdg-open` or `start` instead.
4. Local loopback `--no-auth` controls work immediately: no token, paste or Connection step. With auth on, have the user pipe `miravo status --json` locally to their private clipboard (`| pbcopy`, `| xclip -selection clipboard`, or `| clip`) for one paste in Connection. The kit remembers tokens per admin URL; **Forget tokens** removes them. The control token survives restarts in the same home; the view token rotates, so paste again when read access expires. For read-only access with auth on, filter out `controlToken` before copying (for example, `miravo status --json | jq 'del(.controlToken)' | pbcopy` on macOS). Never put tokens in files, URLs or chat.

Verify the view shows the intended equipment and receives updates. Compare a displayed reading to the same runtime member. If it stays disconnected, check the port, filter and authorization before changing the plant.

After adding or changing faults or methods, update the existing view's inspector controls to match their declared names. After runtime loads, update a filtered view to include the new equipment or omit `template`. Observe the new equipment in authoritative state before suggesting refresh. With no config the kit shows all loaded templates and engine-reported facts only. For member KPIs, labels and per-asset symbols or inspectors, copy exact IDs from `state.assets[].id` (for example, `water-treatment-tank-001`). The `template` filter does not expand short IDs. Use `state.assets[].model` for model keys and `state.lines[].line` for line KPIs.

| Field | What to decide |
|---|---|
| `port` | Admin port from the first ready start JSON; always set it so opening the view without a query works. Neither config nor query set: fallback 8080 with connection help. |
| `title` | The plant's name as the user says it. |
| `template` | Optional id or name to filter one template. Omit to show all loaded templates, including runtime loads and unloads after snapshot/resync. |
| `kpis` | The 3 to 6 numbers that tell this plant's story: `{kind: "member", label, asset, member}` (with a sparkline), `{kind: "line", label, line, metric: "good" \| "scrap"}`, `{kind: "running"}`, `{kind: "faults"}`. Default: running, faults, and good and scrap for the first two lines. |
| `labels` | Display names per asset id ("Raw water pump A", not `pump-001`). |
| `symbols` | Per model id or asset id: a library name (`MiravoPlant.symbols` lists them: pump, tank, valve, heat-exchanger, mixer, filter, compressor, chiller, boiler, fan, conveyor, station, robot, cnc, press, oven, packer, sensor, motor, generator, generic), or `{svg}` drawn on the 48-unit grid with the kit's classes (`mp-s` body, `mp-l` line, `mp-k` solid; stroke 2, round joins, keep inside 2..46). Unmapped models match by name, then `generic`. |
| `inspector` | Per model id or asset id: `members` listed first, `trends` (up to 3), `controls` by name (member, parameter, method or fault). Pick what an operator needs for the task. |
| `layout` | Optional `areaOrder: [area, ...]` in reading order (across, then down). Areas pack to fit the canvas; parallel lines keep separate rows at the same step and shared downstream equipment follows to their right. |
| `theme` | `auto` (default, follows the system; dark when unknown), `dark` or `light`. |

## What the view shows comes from the plant model

Miravo owns the data; the view never computes or fakes plant values, states, counts or faults. Connections are what the template declares: input bindings with physical `flow` ports, and `pipes:` entries (drawn dotted, not simulated). Use `pipes:` to draw connections from shared upstream equipment to parallel machines and onward. These pipes are dotted and labeled “declared, not simulated”. Use [plant flows](production-lines.md#plant-flows-lots-pools-holds) for simulated material splits; the kit does not infer pipes from a flow's `from` graph. Equipment with neither has no pipe in the view. When a real pipe is missing, fix the template (declare the port or the pipe), not the view. Moving flow appears only where the meter on that connection reads above zero, or, between a production line's stations (taken from the engine's line order), while the upstream station runs. Stopped equipment and declared pipes stay still.

## Other tools

When the user wants the view in their own tool (Grafana over MQTT, their app), use the same data: `ws://<admin-host>:<admin-port>/api/ws` (`?token=<viewToken>` with auth) sends `runtime:snapshot` on connect (templates with areas and `connections` `{from, to, medium, kind}`, `assetDetails` with members, controls and input ports, `state.assets`, `state.lines`), then `runtime:tick` deltas and `runtime:event` faults; reconnect on `runtime:resync-required` and on close. The snapshot's `controlTokenRequired` is false for loopback `--no-auth` runs. Commands go to `POST /api/view/commands` (loopback only), with `Authorization: Bearer <controlToken>` only when auth is on, as `{type, assetId, ...}` for `setMember`, `setParameter`, `invokeMethod`, `triggerFault`, `clearFault`. A hosted tool usually cannot reach `ws://127.0.0.1`; never expose a factory publicly to make one work.

## Sharing

The view reads data from a running factory. A teammate needs network reach to your admin port (it binds 127.0.0.1 until you expose it with the user's consent, see [run-and-observe.md](run-and-observe.md)) or runs the same template. Delete views you abandon.

## Faults while someone watches

Keep a watched plant at the requested speed. Run accelerated checks in an isolated copy. Leave user-requested failures and drifts active until recovery is requested; for a live demonstration, use the user's viewing speed. Offer the recovery as a **Try next** prompt in the user's voice (“Fix the press.”) instead of a command to run.

## Final answer

Follow SKILL.md's final-answer format, with the view's `http://127.0.0.1` link as the one link. Local `--no-auth` controls need no setup. With auth on, say you copied Connection JSON only if you did and ask for one paste (remembered afterward).
