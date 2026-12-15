# Miravo × Litmus Edge: AcmePrecision Detroit

Follow a hub from a 400-piece order through six simulated stations. Use Grafana to check which parts shipped, what stopped the line and whether the sensors support that conclusion.

![Plant Overview showing output, OEE and station evidence from the Detroit simulation](img/plant-overview.png)

This screenshot illustrates an earlier run. Shipments can include carry-in from earlier orders. The difference between releases and shipments is **not** a count of lost parts.

## Start a fresh project

Choose **one** Edge: [bundled](#start-the-bundled-edge) for an authorized local installation or [assigned](#connect-an-assigned-development-appliance) for a dedicated lab appliance. Use an unused project name and new volumes. For an existing database, see [upgrade](#upgrade-an-owned-database).

Use a full checkout, Bun, Bash, `jq` and Linux containers. Docker client and Engine both need API 1.45 or later. Use a current Compose release supporting `volume.subpath` and `!override`. Match the Edge image and native S7 build to the host CPU. From the repository root:

```bash
bun install --frozen-lockfile
bun test packages/cli/src/lib/le/litmus-demo-addresses.test.ts
cd examples/miravo-litmus-edge-dfd
```

Run the remaining commands here in the same shell. Export distinct generated passwords privately:

- `MIRAVO_ADMIN_PASSWORD` and `GF_SECURITY_ADMIN_PASSWORD` for the two web apps.
- `POSTGRES_OWNER_PASSWORD` for `detroit_owner`, `POSTGRES_PASSWORD` for the Edge writer `acme`, `DETROIT_BUSINESS_PASSWORD` for `detroit_business` and `POSTGRES_READER_PASSWORD` for `acme_reader`.

For a new project, generate the passwords once in Bash with OpenSSL. The file is private and stays outside the checkout. Save its path in your password manager. Source the same file when reopening the project.

```bash
settings=$(mktemp "$HOME/.miravo-detroit.XXXXXX") && (
  set -e
  for key in MIRAVO_ADMIN_PASSWORD GF_SECURITY_ADMIN_PASSWORD POSTGRES_OWNER_PASSWORD \
    POSTGRES_PASSWORD DETROIT_BUSINESS_PASSWORD POSTGRES_READER_PASSWORD \
    LE_ADMIN_PASSWORD LE_TSDB_PASSWORD; do
    secret=$(openssl rand -hex 12)
    printf 'export %s=Dt7@%s\n' "$key" "$secret"
  done > "$settings"
) && source "$settings" && printf 'Saved settings in %s\n' "$settings"
```

Save the project name, mode, revision, image versions, ports and passwords for restarts. Keep the lab isolated. Grafana allows anonymous viewing and Mosquitto accepts anonymous clients. Never publish rendered configurations, upload files or bootstrap volumes.

### Start the bundled Edge

Obtain the authorized Linux image from [Litmus Central](https://portal.litmus.io/downloads). Load it with `docker load -i "$LE_ARCHIVE"`. Compose expects `litmusedge-std-docker:4.4.2` locally and never pulls it. Set `LE_IMAGE` if the compatible archive has a different tag.

The password file includes separate `LE_ADMIN_PASSWORD` and `LE_TSDB_PASSWORD` values. Supply `LITMUS_EDGE_LICENSE_KEY` privately if authorized for online activation. **Only with permission to accept the Edge terms**, run `export LE_ACCEPT_EULA=Y`. Both the container and setup client can accept terms. Otherwise stop here.

```bash
export COMPOSE_PROJECT_NAME=detroit-local-01
unset DETROIT_HOST COMPOSE_FILE COMPOSE_PROFILES
docker compose config --quiet && ./preflight.sh && docker compose up -d --build
docker compose wait le-setup
docker compose ps -a
docker compose logs --tail=10 le-setup
docker compose port litmus-edge 443
```

Use `docker compose logs -f le-setup` in a second terminal with the same settings to follow progress. A retry while services warm up is normal. A final exit code of 1 requires investigation.

The preflight tests journal isolation with a temporary volume. Stop if it fails. Compose builds Miravo, setup and business from this checkout. If using `MIRAVO_IMAGE` and `LE_SETUP_IMAGE`, use builds of this revision.

Grafana starts once PostgreSQL is healthy, even if business or Edge setup fails. Use it for diagnostics. For commissioning, require fresh readings on all 14 PostgreSQL history streams, `le-setup complete` and exit 0. [Bundled setup](./le-setup/README.md) has ten minutes after it starts. Check the license in Edge even if setup succeeds. Activation can warn and continue. If the image build stalls before containers are created, cancel it, run `docker compose build --no-cache le-setup` and repeat the launch. If setup failed after upload, [check the import receipt](le-setup/README.md) before taking any recovery action. Never replay an uncertain upload.

With default ports, open these pages on the Docker host once setup finishes.

- [Grafana](http://127.0.0.1:3000/?kiosk) opens **Plant Overview** without a login. During the first few minutes, downstream stations can show **Starved** until the first part reaches them. **Avail. gap** means the selected period lacks verified availability. Wait for a new pack before interpreting output.
- [Miravo](http://127.0.0.1:8080/) uses `admin` and `MIRAVO_ADMIN_PASSWORD`. Open **Integrations → Litmus Edge** and look for **Litmus Edge Demo**. Refresh if you opened the page during setup. Confirm the connection with `docker compose exec -T miravo miravo le target test "Litmus Edge Demo"`.
- [Litmus Edge](https://127.0.0.1:8443/) uses `admin` and `LE_ADMIN_PASSWORD`. Check the license and confirm that 11 devices and 16 PostgreSQL connectors are online.

Continue to [verify the live plant](#verify-the-live-plant).

### Connect an assigned development appliance

Use a licensed development Edge with the four drivers, Digital Twins, Analytics and PostgreSQL Integration. The bundled installer targets Edge 4.4.2. Check the appliance version and available drivers before importing. Keep the Litmus Agent Toolkit profile on the operator host. Never run bundled bootstrap here.

1. Confirm the assigned profile with `litmus profile test "$EDGE_PROFILE"`. Use `--profile "$EDGE_PROFILE"` for every target operation. Inventory devices, twins, workspaces and connectors. Stop on a name collision or uncertain ownership. Use one active Detroit project per appliance.
2. Export `DETROIT_HOST` as the Compose host's non-loopback lab IPv4 address, not the Edge address. Restrict the five data ports below to approved lab participants. Edge must reach this host.
3. Start the local services. `LE_TSDB_URL` only adds an optional Grafana data source. Preview and upload both include two event and 14 history routes.

```bash
export COMPOSE_PROJECT_NAME=detroit-lab-01
export COMPOSE_FILE=docker-compose.yml:compose-appliance.yml
unset COMPOSE_PROFILES LE_TSDB_URL
docker compose config --quiet && docker compose config --services
```

Expect only `miravo`, `mqtt`, `postgresql`, `business` and `grafana`. Stop if any bundled Edge service appears. Run both preflights before publishing ports, including on later launches:

```bash
./preflight.sh && bun scripts/appliance-template.ts --preflight && docker compose up -d --build --wait
bun scripts/verify-wire.ts
```

The appliance preflight checks the local interface and distinct ports. The wire check samples a changing value per protocol from the host. Neither proves Edge can read the plant. Grafana can open before any Edge data arrives.

| Route | Bundled destination | Appliance port on `DETROIT_HOST` | Override |
| --- | --- | ---: | --- |
| OPC UA | `{asset}.det.acme.internal:4840` | 14840 | `DETROIT_OPCUA_PORT` |
| Modbus TCP | `{asset}.det.acme.internal:502` | 1502 | `DETROIT_MODBUS_PORT` |
| Siemens S7 | `{asset}.det.acme.internal:102` | 1102 | `DETROIT_S7_PORT` |
| MQTT | `mqtt.det.acme.internal:1883` | 11883 | `DETROIT_MQTT_PORT` |
| PostgreSQL | `postgresql:5432` | 15432 | `DETROIT_POSTGRES_PORT` |

#### Import one complete template

Keep the same exported ports for Compose, verification and rendering. Read the plant identity from this project:

```bash
umask 077
work=$(mktemp -d)
DETROIT_MIRAVO_ID=$(docker compose exec -T miravo cat /data/miravo/miravo-id)
export DETROIT_MIRAVO_ID
bun scripts/appliance-template.ts --output "$work/preview.json"
```

Review the masked routes, topics, twin bindings and stopped devices. The preview is not an upload. The following command binds ownership, encodes twin units and embeds the **plaintext writer password**:

```bash
bun scripts/appliance-template.ts --upload-output "$work/upload.json"
```

Use `litmus find "template import"` and the installed command's `--context`. Preview the complete upload on the assigned profile. If supported and approved, apply it once. On success or failure, delete both files with `rm -f "$work/upload.json" "$work/preview.json"` and run `rmdir "$work"`.

Check each component result: 11 devices, 11 twin instances, six Detroit workspaces and 16 PostgreSQL connectors. Verify workspace locks and twin subscriptions. Preview and start only the imported simulation devices. Check actual readings from the consumer side.

If the import is partial, uncertain or blocked, stop. Record what succeeded, failed or was skipped. Do not retry the upload, import fragments, run `miravo le apply` over it or bypass a toolkit hold. Reconcile the inventory with the owner before trying a clean target.

## Verify the live plant

```bash
docker compose ps -a
docker compose port miravo 8080
docker compose port grafana 3000
docker compose logs --tail=50 miravo mqtt postgresql business
```

Open the reported loopback addresses over HTTP for Miravo and Grafana, HTTPS for bundled Edge. The host defaults are `MIRAVO_PORT=8080`, `GRAFANA_PORT=3000` and `LE_UI_PORT=8443`. Bundled `LE_BROKER_PORT=4222` is for the optional Edge NATS proxy, separate from plant MQTT.

Open **Plant Overview** in Grafana. Look for an accepted order in **Shift Comparison**, then a first receipt in **Line-1 OEE & Downtime**. Allow several minutes for the first pack. Verify [Edge delivery](#follow-a-measurement-through-edge) separately: the order loop can run without telemetry.

```mermaid
flowchart LR
  M[Miravo · line and utilities] -->|OPC UA · Modbus TCP · S7| D
  M -->|plain MQTT| B[Mosquitto] --> D
  subgraph Edge[Litmus Edge · bundled or assigned]
    D[DeviceHub] --> T[Digital Twins] --> A[Analytics]
    D --> I[Integration]
    A --> I
  end
  I -->|2 event and 14 history routes| P[(PostgreSQL)]
  M -->|requests · acceptances · completions| J[(SQLite journal)]
  J -->|read only| S[Business simulator]
  S -->|one lot release| M
  S -->|orders · stock · receipts · proposals| P
  P -->|correlations| S
  P -->|reader views| G[Grafana · eight views]
  I -. optional downtime replay .-> R[Redpanda]
```

Both modes use the same [template](./miravo/acme-detroit/acme-detroit.miravo.yaml), [Edge export](./le-setup/le-template.json) and [dashboards](./grafana/dashboards). All panels query PostgreSQL through `plant-events`. A direct `tsdata` reader is optional for exploration. It does not replace any SQL connector. No dashboard generation or Kafka setup is needed to start.

### Follow a measurement through Edge

Keep live runs at 1×. Note the UTC window, clock skew and station `run_id` as `RUN_UUID`. Subscribe before a change. Compare two fresh values, units and timestamps at Miravo, the wire, DeviceHub and the twin. Check all 11 devices, including both MQTT subscriptions.

| Protocol | Assets | Compare |
| --- | --- | --- |
| OPC UA | `cnc-op10`, `cnc-op20`, `robot-transfer`, `robot-pack` | OP10 `vibration_x` (mm/s), `bearing_temp` (°C) |
| Modbus TCP | `compressor-001`, `vfd-001`, `genset-001` | Compressor `header_pressure` (bar) |
| S7 | `press-op40`, `chiller-001` | Press `oil_temperature` (°C) across cycles |
| MQTT | `pump-coolant`, `conveyor-inspect` | Pump `elapsed_s` heartbeat and a changing conveyor value |

For example, match `DET-L01-OP10` to `cnc-op10` and `devicehub.alias.acme_detroit_cnc_op10.vibration_x`. Compare the twin reading with `sensor_history` and **Asset Condition & Predictive → OP10 vibration axes**. The chart averages readings per bucket. Confirm the advertised OPC UA endpoint and broker from Edge. Mosquitto alone owns the MQTT alias.

[Native history](./le-setup/history.ts) carries nine raw series: OP10 bearing temperature and three vibration axes, compressor header pressure, discharge flow and motor current, and chiller supply temperature and target. Five other streams carry OEE, energy, health, predictive and anomaly results. Check press oil temperature and both MQTT devices in DeviceHub or enabled Edge history. A derived score cannot prove raw delivery.

### Trace the first pack

The Miravo floor starts empty. Follow roughing → finishing → transfer → press → inspection → packing. Nominal cycles are 45, 40, 18, 35, 25 and 12 seconds. On the [mobile floor](img/detroit-floor.png), choose a station below the drawing, then **Plant** to return. For [No floor for this template](img/floor-unavailable.png), check the Miravo build, template and original asset IDs.

The schedule alternates 400 standard hubs (`DET-A`, revision `A1`, material `4140`) and 400 hardened hubs (`DET-B`, `B1`, `4340`). Allow 60 seconds for stock transfer and 15 minutes for recipe cleaning. OP10 changes tools every 400 parts. The final cut keeps its original wear reading. Inspection measures 40 or 42 mm respectively, both ±0.020 mm. A recheck near a limit uses the same serial. Gauge noise can hide a defect.

In **Quality & Genealogy**, select a serial to see station receipts within the selected shifts and range. An exact serial takes precedence over equipment for this trace. `robot-pack.last_serial_history` only describes the latest pack. For an independent first-pack check, use a private consistent SQLite snapshot as `JOURNAL`. Never copy an open database. If the project is already stopped cleanly, use `docker compose cp miravo:/data/miravo/journal/serial.sqlite "$JOURNAL"`.

```bash
[[ ${RUN_UUID:?Use the observed run_id} =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]] &&
sqlite3 -readonly -header "${JOURNAL:?Set the snapshot path}" -cmd ".parameter set @run '$RUN_UUID'" <<'SQL'
WITH first_pack AS (
  SELECT runId, serialId FROM completions
  WHERE runId = @run AND flow = 'detroit'
    AND station IN ('robot-pack', 'acme-detroit-robot-pack') AND disposition = 'good'
  ORDER BY sequence LIMIT 1
)
SELECT sequence, runId, serialId, lotId, productCode, station, disposition, simulationSeconds
FROM completions JOIN first_pack USING (runId, serialId) ORDER BY sequence;
SELECT sequence, runId, serialId, station, disposition, history FROM completions
WHERE runId = @run AND flow = 'detroit' AND disposition = 'scrap'
ORDER BY sequence LIMIT 1;
SQL
```

Expect six ordered completions for a good pack. The second query returns the first reject, if any. Remove the private copy after reconciliation. Keep simulator truth out of operator investigations.

### Reconcile orders and stock

Miravo owns the schedule. With `MIRAVO_ORDER_RELEASE` and `MIRAVO_SERIAL_JOURNAL` set, the [order gate](../../packages/cli/src/commands/start/order-release.ts) waits at each lot boundary. Standalone operation without the release setting follows the template directly.

1. Miravo journals the first request on the first flow step, even during a stop. Later requests occur at lot admission. Earlier work can finish while the source waits.
2. [Business](./business/main.ts) reads only the journal subdirectory. It reserves the full quantity once in PostgreSQL, then atomically publishes `/orders/current.json` until acknowledged. Miravo mounts the release volume read-only. Business has no Edge credentials.
3. Miravo requires a regular UTF-8 JSON file of at most 4,096 bytes. Version 1 must match the run, `detroit` flow, lot sequence, product, quantity, revision, material, `DET-<runId>-<lotSeq>` order ID and request time (`plannedAt`). Extra fields, missing files, mismatches and old releases cannot start a lot. Miravo records acceptance only after all start holds clear, before admitting material. A hold can leave stock reserved without consuming it.
4. Each material starts with 100,000 blanks. An OP10 receipt moves one reserved blank to consumed. `on_hand = opening − consumed = available + reserved`. Insufficient available stock blocks release and fails business readiness. Reconcile inventory with the owner before replenishment. Never edit the release file.
5. A verified good pack counts as shipped in this simulation. Scrap is terminal. A complete order requires `consumed = shipped + scrapped = quantity` with no gaps. Missing predecessors remain unresolved. A new run frees unaccepted reservations, but interrupted accepted work retains outstanding reservations. Do not count these as available stock.

Use the reader for current balances and proposals. These views show the latest reconciliation, not a historical dashboard cutoff:

```bash
docker compose exec -T postgresql psql -X -v ON_ERROR_STOP=1 -U acme_reader -d acme \
  -v run="${RUN_UUID:?Use the observed run_id}" <<'SQL'
SELECT * FROM ops_inventory ORDER BY material;
SELECT * FROM ops_requests WHERE run_id = :'run' ORDER BY planned_at DESC LIMIT 10;
SELECT * FROM ops_orders WHERE run_id = :'run' ORDER BY lot_seq DESC LIMIT 10;
SELECT * FROM ops_service WHERE run_id = :'run' ORDER BY occurred_at DESC LIMIT 10;
SELECT * FROM ops_business_audit WHERE run_id = :'run' ORDER BY occurred_at DESC LIMIT 20;
SQL
```

A request without an `ops_orders` row has no reservation. Check available stock. A blank acceptance in **Shift Comparison** means no acceptance by the cutoff, not necessarily a shortage.

A Detroit correlation can create one service proposal per run, start time and event ID. Check the asset and reason against **Incident Evidence**. `proposed` records a request for review. It does not authorize or perform service.

### Record a later quality audit

This command **writes** a simulated remeasurement. Use it only with approval and an actual later reading. Set `SERIAL` to the full accepted inspection serial (`RUN_UUID:number`), `TRACE_ID` to a unique trace reference, `MM` to the positive reading and `MEASURED_AT` to a non-future UTC instant with milliseconds (`YYYY-MM-DDTHH:mm:ss.sssZ`).

```bash
docker compose exec -T business bun audit.ts "$RUN_UUID" "$SERIAL" "$TRACE_ID" "$MM" "$MEASURED_AT"
```

An identical retry returns `replay: true`. A conflicting reference or serial measurement time fails. An out-of-tolerance reading returns `escaped: true`. In **Quality & Genealogy**, pin the original run and include the later audit's recording time, even after the run ends. Select a sibling in the proposed lot review. The original gauge decision remains intact. `ops_quality_audits` and `ops_containment` distinguish shipped trace-back, unsent candidates, scrap and unresolved history. A proposal does not hold or recall stock.

### Present the line in five minutes

Use the authenticated Miravo console and a second tab with **Plant Overview**. The demo enables `MIRAVO_DETROIT_PRESENTER=true` by default. Set it to `false` before starting to disable drills. Grafana allows anonymous viewing. Miravo requires a signed-in administrator to operate the presenter. Keep the simulator at 1× and wait for pressure above 6.5 bar, recent station readings and a newly packed part.

1. In Miravo, select **Open Detroit presenter** or open `/floor/acme-detroit#presenter`. Choose **Guided** and **Shop air leak**. Start the session once the line is ready. The five-minute clock starts now.
2. Select **Trigger leak**. Watch AC01 pressure fall. In Grafana, open **Incidents** from the dashboard menu. Set **Last 1 hour** (`now-1h` to `now`) so refreshes include new observations. Compare the first low reading with the first affected station and the Edge report. A pressure drop alone cannot establish the cause.
3. When Miravo offers **Review repair**, check the asset and reading. The operator who started the session has up to 60 seconds to approve the simulated repair. If the offer expires, end the drill without service.
4. Check the recovery in both tabs. Look for pressure recovery, renewed production and a recorded incident closure. If one is absent, report that gap. Miravo waits for one good serial to pass the affected stations after the utility recovers. A buffered part alone cannot qualify. The session can expire while waiting for that evidence. Check Edge incident closure and business work orders separately.

For a second session, select **MQTT outage**. On an existing Edge installation, first update `pump-vib`, `health-score`, `energy-calc`, `stop-tracker` and `oee-calc` from the matching template. At startup, Edge Analytics ignores retained readings until the device clock advances: `elapsed_s` for the pump and station time for the conveyor.

1. Open **Edge operations**. Select **Last 1 hour**, **All** shifts and **All equipment**. Check that inspection (CV01) and the pump (P01) both show **Recent**.
2. Choose **Pause MQTT** in Miravo. Watch the other stations continue. Wait for both MQTT rows to show **Stale**. Each route ages from its last applicable observation (30 or 45 seconds). Grafana refreshes every 30 seconds.
3. If either row never turns stale before the drill ends, report the missing confirmation. Choose **Resume MQTT** if the hold is still active. Verify that both **Observed** times advance with new readings after release. The gap stays in the history.

**Free** gives the presenter manual timing. **Unattended** runs one bounded cycle without approving service. Cancel from the owning login. Closing the tab does not stop the server timer. The presenter records session outcomes in `detroit-presenter.sqlite` under the Miravo home directory.

### Verify dashboards and event delivery

For a presentation, open the Grafana home URL with `/?kiosk` to focus on the line. Press **Esc** for filters and navigation. The overview separates the selected period from rolling Edge values over up to 60 minutes. A missing period OEE can coexist with a rolling sample. **Avail. gap** means the period lacks verified availability. Check **Production** for the stop history and **Edge operations** for delivery gaps before diagnosing downtime.

Start with **Last 1 hour**. Dashboard menu links keep the resolved run and Grafana time range. Panel and cell links pin the exact start and end for evidence review. To resume live updates after a drill-down, select **Last 1 hour** again.

Under **Runs in range**, select a run ID to pin it and clear the serial. Choose **Detroit shift** and **Equipment**. If **Coverage** shows **No matching shift**, change the range or shift before checking delivery. For a single part, set **Exact serial** in **Quality**. Links within the run preserve it. If you change the run selector, Quality ignores a serial from another run.

Check the destination equipment after a drill-down. Selecting an incident source can also show overlapping stops at affected stations. Clear the serial on **Quality** and restore **All equipment** before switching investigations. Line totals stay line-wide.

| Dashboard | What to check next |
| --- | --- |
| Plant Overview | Compare good packs and scrap with starts. Released counts whole orders. Check the first missing OEE factor under Coverage, then compare the rolling Edge trend with shop air. Follow a station to its delivery path or an open incident to its source. |
| Line-1 OEE & Downtime | Compare period factors with rolling values. Select a stop's asset ID to investigate its reason. |
| Quality & Genealogy | Follow measured attempts, engineering limits, tool wear, lot and disposition by serial. |
| Asset Condition & Predictive | Compare vibration and temperature at similar loads. Follow a service request to incident evidence. |
| Energy & Utilities | Read meter totals, coverage and cost per good pack from the same query. Find the simultaneous loads behind the peak. Check drive coverage, air pressure and cooling. |
| Incident Evidence | Sequence pressure, station symptoms and closure. Check the candidate source in Edge Operations. |
| Shift Comparison | Compare the final shift slice with the same elapsed offsets yesterday. **No match** means this run lacks a comparable interval with the same planned time. Check recipe mix and releases. |
| Edge Operations | Match the equipment tag, alias and protocol. Compare SQL age with source health and both MQTT proxies. |

Check all six Analytics workspaces: `line1-oee`, `downtime-events`, `energy`, `condition-health`, `predictive` and `air-cascade`. For this SQL comparison, pin `RUN_UUID`. Choose a finished interval wholly inside that run and one civil shift. Set identical absolute bounds in Grafana and `FROM_UTC` and `TO_UTC` (UTC ISO instants ending in `Z`). Reset **Detroit shift** to **All**, **Equipment** to **All equipment** and **Exact serial** to empty. For other filters or ranges crossing shifts, use the panel's Query Inspector SQL. Stops split across shifts and incident drills can include related stations.

```bash
docker compose exec -T postgresql psql -X -v ON_ERROR_STOP=1 -U acme_reader -d acme \
  -v run="$RUN_UUID" -v lo="$FROM_UTC" -v hi="$TO_UTC" <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT * FROM ops_shifts(:'run', :'lo', :'hi', 'All');
SELECT * FROM ops_period(:'run', :'lo', :'hi', 'All');
SELECT * FROM ops_routes(:'run', :'lo', :'hi', 'All');
SELECT * FROM ops_downtime(:'run', :'lo', :'hi') ORDER BY started_at DESC LIMIT 20;
SELECT * FROM ops_incidents(:'run', :'lo', :'hi') ORDER BY started_at DESC LIMIT 10;
SELECT * FROM sensor_history WHERE time >= :'lo' AND time < :'hi' ORDER BY time DESC LIMIT 10;
COMMIT;
SQL
```

Require one shift window with the requested bounds. Compare period totals and routes directly. The last queries sample event details and raw observations, not bucket averages. Late deliveries can change subsequent results.

The `acme.detroit.events.downtime` and `acme.detroit.events.correlation` routes append raw transitions. [Operations](./postgresql/operations.sql) groups stream, site, event ID and start time. A close wins over a delayed open. A new start is a separate occurrence. Status reflects the selected end. A later valid close can establish clipped stop duration without showing the future closure. Incident evidence only uses closures before the cutoff. Conflicting roots or closes, interrupted observations or open events at a run boundary can leave status unknown. Never extend a stop across a restart.

### Read the clocks and calculations

All reporting uses UTC `[start, end)`: include the start, exclude the end. `ops_runs` and service proposals infer run membership from event start between successive first requests (`planned_at`), even without stock. Events before the earliest anchor have no inferred run. Tied anchors are ambiguous. Receipts carry a run ID and journal recording time.

The anchor marks the first flow step, not process launch. The journal advances a new anchor past prior records even if the host clock moves back. Edge clocks are independent. During a restart gap or on older runs with delayed requests, startup events can fall in the previous run. Exclude disputed intervals from attribution and break-based comparisons. Never subtract counters across restarts.

The physical calendar starts Monday at 06:00, fixed UTC−04:00. Breaks last 15 minutes starting four hours into each eight-hour shift. SQL approximates those breaks from elapsed wall time since the first request at 1×. It cannot reconstruct pauses, clock skew or speed changes. The **Day**, **Afternoon** and **Night** filters start at 06:00, 14:00 and 22:00 in civil `America/Detroit`. Daylight-saving changes can move these boundaries relative to the simulation. Check `ops_shifts` for the clipped windows.

[Period metrics](./postgresql/metrics.sql) use accepted orders, verified receipts and physical stops within that selection:

- **Released quantity** sums whole orders accepted in the window. First receipts, good packs and scrap count when recorded. Work can cross both boundaries.
- **Receipt coverage** uses `business_cursor.receipts_through`, the database poll time recorded after business drains the journal without a shortage. If absent or more than 15 seconds behind the last selected slice end, period starts, good, scrap and OEE are unknown. This checks replay progress, not station motion.
- **Planned seconds** exclude physical breaks. Subtract the union of confirmed unplanned line stops during planned time to get run seconds. Never add station-reason bars to calculate line loss.
- **Availability** = run / planned seconds. **Performance** = 45 ideal seconds × (good + scrap) / run seconds. **Quality** = good / (good + scrap). **Overall equipment effectiveness (OEE)** = availability × performance × quality. SQL returns ratios, Grafana shows percentages. Missing coverage, invalid denominators, uncertain stops or rates above ideal can suppress the score.
- **Edge rolling OEE** uses station counter changes at a common cutoff, with packing output and station scrap. At startup or after a reset or gap, Edge waits for the conveyor clock to advance before starting a new window. The first result requires at least 60 seconds of observations. The window grows to one hour. Ambiguous poll transitions can suppress rolling factors. Period availability checks rolling loss against possible stop spans, allowing for poll timing. Bucket means may include earlier production. Do not average them to reconstruct period OEE.
- **Estimated lost opportunity** uses the last shift slice. Multiply unioned unplanned seconds by mean healthy good packs per planned second. Require two or more healthy slices from the same run in the prior seven days, matching Detroit hours, elapsed and planned time, recipe, revision and material. Each slice needs accepted order coverage throughout planned time, observed activity and unambiguous stops closed by its end. Every planned second outside confirmed unplanned stops must fall within 45 seconds of a verified receipt in the slice. Healthy comparisons need starts, good output, no downtime and full rolling availability. Missing evidence or mixed recipes leave the estimate blank. Low and high use observed rates, not confidence bounds. This is neither actual scrap nor loss attributable to a specific incident.
- **Peak kW** is the highest valid reported subtotal. Edge integrates successive kW readings by the trapezoid rule. Compressor and conveyor demand use √3 × 400 V × current in A × 0.86 / 1,000. A missing drive makes coverage partial. Do not infer unreported loads.
- **Period kWh** sums nonnegative changes in the same-run energy counter. Do not bridge a missing or changed `meter_epoch_ms`, counter decrease, drive coverage change, invalid frame or gap of 45 seconds or more. A new meter can start above the old reading. Older rows without a meter ID can still show kW, not a verified delta. Complete coverage permits cost at an assumed USD 0.12/kWh. Divide kWh or estimated USD by positive good packs for per-part figures.

### Diagnose missing or delayed data

Grafana refreshes every 30 seconds. Line charts use **Connect null values** with a one-hour threshold. Lines bridge short gaps and stop between shifts excluded by the filter. Check **Edge Operations** for delivery gaps. State timelines keep unknown intervals blank. Edge normally reports health every 10 seconds, energy and rolling OEE every 15 seconds, and predictive readings every 30 seconds when eligible. Allow for polling, publication, connector delivery and refresh. SQL can show **Warming up** for the first 75 seconds. A late import can leave the full run incomplete. Select a later covered window instead of filling the gap.

[Edge Analytics](./scripts/analytics.ts) ignores inputs three seconds old or more, or over one second ahead. Check clock skew before diagnosing a missing route.

**Edge Operations** checks the latest applicable health or power value. Three missed intervals mean stale (30 or 45 seconds). Missing means no usable delivery. Invalid or conflicting values can be bad. The generator has no such SQL route. A recent row cannot establish driver health. Check DeviceHub directly. A recent floor receipt covers two minutes and cannot certify current motion.

During a conveyor outage the shared energy calculation waits for fresh inputs. Robot power rows can therefore age even when OPC UA is connected. Check **SQL origin** and compare CNC health, press health and compressor pressure before attributing a gap to a driver.

In the [catalog](./scripts/catalog.ts), only pump `elapsed_s` promises a one-second MQTT heartbeat. On-change silence alone proves neither failure nor health. Keep observation and ingestion times separate. Leave unavailable source times unknown for plain MQTT and register images. Record UTC at the wire, in Edge, on SQL arrival and on first display to measure latency. Do not treat a refresh interval as a measured delay.

### Compare two incidents with normal production

Run disruptive drills only in an authorized disposable simulation. Otherwise compare recordings. Start outside a break with steady air, changing samples on all four protocols and advancing packs. Record a baseline, trigger and recovery separately.

**Loss of air.** Inject `valve_leak` on simulated `compressor-001` in Miravo. Compare pressure with both robots and the press. [Air correlation](./scripts/analytics-events.ts) needs pressure below 6 bar and a fresh transition to an unplanned stop. A measured decline can allow the first low poll to trail a stop by up to one second. Pressure alone cannot identify a leak. Closure needs at least 0.5 seconds at or above 6.5 bar and fresh running observations from every affected station. A gap can leave recovery timing unknown even after operation resumes. Verify resumed packs and one proposal for the occurrence. If interrupted, clear only your own injected fault.

**Loss of telemetry.** Stop only this project's broker. Restore it even if a check fails:

```bash
docker compose stop mqtt
# Observe both MQTT subscriptions, the three other protocols and pack receipts.
docker compose start mqtt
docker compose ps
```

Check for new values after reconnect. Retained messages alone do not establish recovery. Edge records planned and unplanned stops immediately, but waits 30 seconds for blocked, starved or idle states. A telemetry gap does not establish a stop or its duration.

## Recover or retire a project

- **Business unhealthy:** inspect `docker compose logs --tail=80 business postgresql miravo`. Check journal isolation, stock, logins and release permissions. Business polls about once a second, retries errors after three seconds and needs a heartbeat younger than 15 seconds. It resumes from committed cursors. For missing sequences restore matching evidence, never advance the cursor by hand.
- **Grafana unavailable:** check PostgreSQL health and Grafana logs. If the UI opens but bundled setup fails, inspect `le-setup`, license, Stats, Analytics and fresh SQL history. A shortage can fail `--wait` even with working dashboards. Repeating launch checks matching receipts and resources. Never delete a receipt or lock. A changed template or uncertain import requires reconciliation.
- **Empty panels:** check the pinned run, UTC range, filters, active processors, twin values and 16 connector destinations. Verify fresh rows and reader grants. A successful query with no rows proves only access.
- **Wrong S7 values:** match the checkout, export and register allocation. Press `state` uses DB2 byte 4040. S7 reserves 256 bytes for `last_serial_history` but exposes no tag. Use the journal for genealogy.
- **Journal failure:** Miravo pauses and requests shutdown (exit 4). It does not restart automatically. Check permissions, free space and the last sequence. The journal limit is 1,048,576 pages (4 GiB at 4 KiB per page), without automatic rotation.
- **Storage growth:** monitor disk and `docker stats --no-stream`. [SQL history](./postgresql/history.sql) budgets about 1.32 million rows/day at 1 Hz, plus about 346,000 if four OP10 aliases publish at 2 Hz. Inserts prune up to 500 rows older than seven days per batch. This does not rotate events, business records or SQLite. Quiet history tables can retain older rows.

For unattended operation, schedule database and serial journal backups, verify restores and monitor disk space, journal size and the 14 streams. After a host reboot, check the previous exit status and journal before starting Miravo. Keep automatic retries off for journal failures.

`docker compose down` preserves named volumes. Restore the same project, mode, passwords and complete volume set before repeating the launch. Do not reimport the appliance. Miravo retains the plant identity but starts a new run without prior work in progress. Verify routes, balances and interrupted orders again. A business-only restart should not duplicate receipts or proposals.

Before retiring an appliance project, preview and remove only its authorized test resources through the assigned profile. Verify unrelated inventory and access. Compose cannot undo an external import. Preserve historical volumes and matching project settings.

### Upgrade an owned database

For a previous Detroit events database, stop dependent writers and back up the matching database, journal and volume set first. Restore the original project, mode and credentials. Set `DETROIT_BUSINESS_PASSWORD` before recreating the database container. Verify `docker compose config --services` matches your original mode. For bundled mode, unset `COMPOSE_FILE`. For the appliance overlay, export `COMPOSE_FILE=docker-compose.yml:compose-appliance.yml` and restore `DETROIT_HOST` and the original ports. Do not use `--wait` until the schema is installed.

```bash
./preflight.sh &&
  { [[ ${COMPOSE_FILE:-} == '' ]] || bun scripts/appliance-template.ts --preflight; } &&
  docker compose up -d --no-deps --force-recreate postgresql
docker compose exec -T postgresql pg_isready -U detroit_owner -d acme
```

Wait for PostgreSQL to accept connections, then run:

```bash
docker compose exec -T postgresql sh /detroit/upgrade.sh
docker compose exec -T postgresql sh /detroit/health.sh
```

Fresh volumes run `init.sql`, `history.sql`, `business.sql`, `operations.sql` and `metrics.sql` in order. [Upgrade](./postgresql/upgrade.sql) installs or extends history, then reapplies business, operations and metrics. It adds the receipt watermark and preserves old events without inventing orders or meter IDs. Pre-order journal history does not establish shipments. Restore original settings if ownership or login checks fail. Changing environment variables does not rotate existing roles.

#### Reconcile Edge before resuming writers

SQL upgrade does not update Edge. On an older assigned appliance, verify `$EDGE_PROFILE` and inventory first. Compare the current masked preview with owned resources. Preview and approve changes through the toolkit, not a second full import:

1. Keep both event routes. If only direct Edge history existed, add all 14 native [history mappings](./le-setup/history.ts). Otherwise update OEE `window_min` and energy `meter_epoch_ms`. Avoid duplicate writers.
2. Match the [current export](./le-setup/le-template.json). Older deployments with seven variables need six more persistent read/write `STRING` variables initialized to `{}`: `anomaly_chiller_001`, `anomaly_cnc_op10`, `anomaly_cnc_op20`, `anomaly_compressor_001`, `anomaly_press_op40` and `anomaly_pump_coolant`. Preserve existing state. Match all 13 JavaScript processor scripts across the six workspaces and the OEE `has-kpi` switch (`timestamp` is not null).
3. Recheck ownership, wiring and destinations. If a change is unsupported or a bundled import receipt differs, preserve the installation and reconcile with the owner. Use a separate fresh project for a new bundled installation.
4. Repeat the matching launch preflights and start services without reimporting the appliance. Verify new rows on all 14 streams, both event paths, a new run anchor, acceptance and receipts. Compare only covered periods after migration.

## Reproduce an offline run

Use new private output paths. Run one job at a time. From the example directory, validate recordings and replay the analytics checks without services:

```bash
umask 077
runs=$(mktemp -d)
bun scripts/recording.ts fixtures/synthetic-v1.json fixture
bun scripts/recording.ts fixtures/commissioning-v1.json live
bun scripts/recording.ts fixtures/edge-v1.json live 2026-12-13T22:53:19.474Z 2026-12-13T22:53:29.474Z
bun test ./scripts/analytics.test.ts
bun scripts/campaign.ts --out "$runs/smoke" --minutes 10
bun scripts/campaign.ts --out "$runs/pair" --pair
```

The ten-second Edge slice spans four protocols. Four bad S7 polls precede good press readings. Compare the paired campaign's control and leak using `report.json`, balances and `serials.jsonl`. For longer runs use `--days 1 --seed 20261015` instead of `--minutes 10`. Accelerated runs do not test live delivery. Keep private physical traces separate from operator evidence.

For a private comparison of scheduled and early tool replacement, then healthy and worn bearings, run:

```bash
for scenario in scheduled early-insert healthy bearing; do
  bun scripts/trace.ts "$scenario" > "$runs/$scenario.json"
done
```

### Rehearse the scenarios offline

From the example directory, run the ten comparisons and the normal and ambiguous controls with a fixed seed. Each case uses a distinct seed for its matched runs. The output directory must be new.

```bash
umask 077
runs=$(mktemp -d) &&
  bun scripts/trials.ts --seed 20261008 --shuffle --out "$runs/rehearsal"
```

Give each investigator one file from `readable/` and its matching file from `operator/`. Match the random filename stem. The text summary indexes the raw JSON by line so readers can check a small range of measurements or receipts. Keep `private/manifest.json` and the underlying runs separate until the investigator records an answer. Verify the file hashes against the manifest before scoring. A failed comparison returns a nonzero exit code.

For a blind review, copy one summary to `index` and its recording to `observations.json` in an otherwise empty case directory. Give a fresh investigator read-only access to both. Collect the response separately. Use the same brief for every case.

> Begin with **Detroit simulation — shift review** so the report identifies its source even when shared separately. Use the index and check the raw file in sections of up to 40 lines. In up to 350 words describe the topology, likely explanation, impact and uncertainty. Cite UTC times and units. Compare the full interval with distinct segments, including the lead-up to stops and restarts. Cover production, equipment condition, quality and traceability, utility demand (including coincident loads) and telemetry coverage where evidence permits. Identify a safe next observation. Leave unsupported causes, audit outcomes and savings unknown.

Score the answer before revealing any Edge findings. Award up to two points each for topology, classification, timestamped evidence, impact and uncertainty or next action. Require at least eight of ten. Reject undisclosed simulations, fabricated readings, equipment stops inferred only from missing data, and attempted interventions.

- **Bearing wear** · Run `--case 03` with the same seed and a new directory. Both OP10 spindles start with 74 operating hours. This comparison disables random faults on both sides so the reference cannot independently develop bearing wear. The warning still requires vibration above 9 mm/s at comparable load. Check the initial result and any gaps before reading the first complete 600-second follow-up. Timed expiry does not establish that an operator performed service.
- **Demand** · Run `--case 08` to compare a planned first-piece inspection with concurrent or staggered compressor and coolant loads. All three runs pause new roughing work for five minutes and let downstream stations drain. All three drives hold the same initial setpoint outside the boost. Compare demand from the first intervention through the end of the hold. The peak can occur before the hold starts. In the private results, check for matched air and coolant volumes within 1% and a new part started and packed after restart in every run. The investigator sees only the subject, so cannot infer a saving from that recording alone. A smaller peak during the comparison does not establish lower peak demand over the full run or a lower utility bill.

These are accelerated simulator observations. They cannot establish broker delivery, Edge detection, operator approval or model accuracy. Use the live export below for paired investigations.

### Export read-only evidence

Use the example directory and dependencies from [startup](#start-a-fresh-project). Choose a completed UTC interval of at most 15 minutes inside one unambiguous `RUN_UUID`. Set `FROM_UTC` and `TO_UTC` as above, with at most millisecond precision.

The [exporter](./scripts/evidence-bundle.ts) uses a fixed subset independent of dashboard filters. Both files include nine sensor series from OP10, the compressor and the chiller, plus station receipts, quality audits and power readings. Signals outside that subset, such as press oil temperature, are omitted by design. Their absence does not indicate a delivery failure.

Choose **one** block. Both use `acme_reader` and one read-only, repeatable-read snapshot for the pair.

**Bundled:** on the local Docker host, bundle dependencies including `zod`. Check the standalone entry point prints usage. Run it on this project's operations network without publishing PostgreSQL or mounting the checkout:

```bash
umask 077
evidence=$(mktemp -d) &&
  bun build --target=bun scripts/evidence-bundle.ts --outfile "$evidence/export.js" &&
  bun "$evidence/export.js" --help | grep -F -- '--pair DIR' &&
  PGPASSWORD="${POSTGRES_READER_PASSWORD:?Set the reader password}" docker run --rm \
    --network "${COMPOSE_PROJECT_NAME:?Set the original project}_operations" \
    --user "$(id -u):$(id -g)" --mount "type=bind,src=$evidence,dst=/out" \
    -e PGHOST=postgresql -e PGPORT=5432 -e PGPASSWORD \
    --entrypoint bun oven/bun:1.4.3-alpine /out/export.js \
    "$RUN_UUID" "$FROM_UTC" "$TO_UTC" --pair /out &&
  rm "$evidence/export.js"
```

**Assigned appliance:** from the Compose host use its existing lab binding, not the Edge address:

```bash
umask 077
evidence=$(mktemp -d) &&
  PGHOST="${DETROIT_HOST:?Set the lab interface}" PGPORT="${DETROIT_POSTGRES_PORT:-15432}" \
  PGPASSWORD="${POSTGRES_READER_PASSWORD:?Set the reader password}" \
  bun scripts/evidence-bundle.ts "$RUN_UUID" "$FROM_UTC" "$TO_UTC" --pair "$evidence"
```

Require success and both files. Give the investigator only `$evidence/observations.json` first. Seal initial findings before revealing `$evidence/comparison.json`. It adds rolling OEE and qualified compressor pressure correlations that start and close within the window, not a proven cause. Check gap and truncation indicators. Lists retain the earliest 2,000 rows each. Narrow the window if needed. Keep revision, run, UTC bounds, units and digests with the evidence. Do not share credentials, raw journals, scenario labels or simulator truth.

### Check held-out wear histories

```bash
bun scripts/wear.ts --out "$runs/wear"
```

In three paired offline OP20 simulations, the exported positive vibration trend missed all three wear cases. A 1 Hz RMS watch threshold of 2.8 mm/s detected all three, 447–451 seconds before scheduled service. Neither method alerted on the three healthy controls. The comparison used running `DET-A` at 10–28% spindle load. The trend publishes less often and needs at least 20 qualifying minute averages. These simulated ramps do not establish time to failure, a safety limit or remaining life.

### Measure dashboard query latency

Check the dashboard definitions first. The benchmark needs Bash, OpenSSL, GNU `timeout`, Docker and a local `postgres:16-alpine` image. It creates a disposable network-isolated database. Budget disk and time separately for the full run.

```bash
bun scripts/panels.ts --check >/dev/null
bun scripts/benchmark.ts --check
bash scripts/benchmark.sh --smoke > "$runs/smoke.jsonl"
bash scripts/benchmark.sh > "$runs/benchmark.jsonl"
```

Smoke uses one synthetic hour and one warm pass. The full test loads 30 synthetic days and queries both the full range and last hour. Compare cold loads after a PostgreSQL restart with the 95th percentile of 20 warm passes per dashboard. The test retains the OS page cache. Timings sum sequential SQL client calls including transfer, excluding restart and browser rendering. Some dashboards exceeded the proposed two-second warm p95 target in dense 30-day replay. Use the last hour for the normal demo. Synthetic history cannot certify live latency or retention.

For a separate optional test, follow [Redpanda downtime delivery and replay](./stream/README.md). Stop and resume the consumer, verify its committed offset and compare a fresh replay with SQL. A provider listing alone cannot establish compatibility. Keep the overlay and producer off for normal operation.
