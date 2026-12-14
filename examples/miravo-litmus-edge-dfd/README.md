# Miravo × Litmus Edge: AcmePrecision Detroit

```mermaid
flowchart LR
  M[Miravo · one simulated line and its utilities] -->|OPC UA · Modbus TCP · S7| D
  M -->|plain MQTT| B[Mosquitto] --> D
  subgraph Edge[Litmus Edge · bundled OR assigned]
    D[DeviceHub] --> T[Digital Twins] --> A[Analytics]
    D --> H[(Edge history)]
    A --> H
    A --> I[Integration]
    D --> I
  end
  I -->|events and optional history| P[(PostgreSQL)] --> G[Grafana]
  H -. direct history when available .-> G
  M --> J[(SQLite · serial completions)]
```

Run one simulated Detroit plant. Watch the first blank become a packed hub, then compare a loss of shop air with a loss of sensor data. The [plant template](./miravo/acme-detroit/acme-detroit.miravo.yaml) drives all 11 assets. Only the broker runs separately from the physical simulation.

## Start a fresh project

Choose **one** Edge. Use the [bundled quick start](#start-the-bundled-edge) for an authorized local installation or the [appliance procedure](#connect-an-assigned-development-appliance) for a dedicated development Edge. Neither procedure migrates an existing demo.

Use a full checkout, Docker Engine 24+ with Linux containers and Docker Compose **2.24.4+** (the overlay uses `!override`). Use Bun with the repository lockfile for the appliance and offline tools. From the repository root:

```bash
bun install --frozen-lockfile
bun test packages/cli/src/lib/le/litmus-demo-addresses.test.ts
cd examples/miravo-litmus-edge-dfd
```

Run the remaining commands here, in the same shell. Use an unused Compose project name. Save the name, mode, revision, image versions, port choices and credentials privately for restarts. Never attach old volumes or point either mode at production equipment.

- Match the host architecture to the Edge image and Miravo's native S7 library. A build for one CPU does not qualify another. Allow room for the source build, database writes and the journal. There is no measured minimum RAM or sustained capacity guarantee for the complete stack.
- Keep secrets in a local secret store. Export distinct generated values for `MIRAVO_ADMIN_PASSWORD`, `GF_SECURITY_ADMIN_PASSWORD`, `POSTGRES_OWNER_PASSWORD`, `POSTGRES_PASSWORD` and `POSTGRES_READER_PASSWORD`. The last three belong to `detroit_owner`, `acme` (Integration writer) and `acme_reader` (Grafana) respectively. All three are required for an appliance. Do not rely on local demo defaults outside loopback.
- Use a private lab network. Grafana permits anonymous viewing. Mosquitto accepts anonymous clients. The industrial endpoints are for this simulation only. Never publish a rendered Compose configuration, upload file or bootstrap volume.

Start with **all new volumes**, including PostgreSQL. The [entrypoint](./miravo/entrypoint.sh) locks the plant home for the life of Miravo and binds it to the project, mode and plant UUID. A second writer or mismatched identity fails. Do not remove locks or ownership files. Miravo does not restart automatically on exit.

### Start the bundled Edge

Obtain a compatible licensed image from [Litmus Central](https://portal.litmus.io/downloads). Compose expects `litmusedge-std-docker:4.4.2` locally and **never pulls it**. Load the authorized archive with `docker load -i "$LE_ARCHIVE"`. If the printed tag differs, export it as `LE_IMAGE`. The pin is a build target, not proof of availability or a successful first boot.

Export `LE_ADMIN_PASSWORD` and `LE_TSDB_PASSWORD` for separate Edge admin and history reader accounts. Supply `LITMUS_EDGE_LICENSE_KEY` privately if authorized for online activation. Check actual license status in Edge. Setup can continue after an activation warning. Do not assume a trial is available.

**Only with authorization to accept the Edge terms**, set `LE_ACCEPT_EULA=Y` before launch. Both the container and first-boot client can accept terms. The default is `N`. If approval, licensing or the image is unavailable, stop here. An appliance run cannot verify bundled setup.

```bash
export COMPOSE_PROJECT_NAME=detroit-local-01
unset DETROIT_HOST COMPOSE_FILE COMPOSE_PROFILES
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
docker compose logs --tail=80 le-setup
docker compose port litmus-edge 443
```

Compose builds Miravo and `le-setup` from this checkout. To use prebuilt images, set `MIRAVO_IMAGE` and `LE_SETUP_IMAGE` to builds of this same revision. Do not mix a release image with a different checkout's register plan.

Bundled startup has not been verified end to end on this revision. Before Edge boots, `edge-bind` checks the plant and bootstrap identities and marks the fresh Edge data volume. [Setup](./le-setup/README.md) takes a separate exclusive lock on the bootstrap volume. The plant watches the read-only token mount and saves the **Litmus Edge Demo** target with `le target add --label` or `le target update` by label.

Wait for `le-setup complete` and exit code 0 before opening Grafana. Setup has a ten-minute deadline after it starts. It checks the plant, imports one copy of the [sanitized export](./le-setup/le-template.json), starts devices and checks changing samples in Edge history. It grants `grafana` read access to `tsdata`. The two PostgreSQL connectors carry events only. The Edge API key stays in the project; it is not a broker password.

### Connect an assigned development appliance

Use an already licensed, signed-in development appliance with the four drivers, Digital Twins, Analytics and PostgreSQL Integration. The development target is Edge 4.4.1. Verify the installed build and entitlements before import. Never run bundled bootstrap against it. Keep the Litmus Agent Toolkit profile on the operator host.

1. Confirm the assigned profile with `litmus profile test "$EDGE_PROFILE"`. Use `--profile "$EDGE_PROFILE"` on every appliance operation. Inventory devices, twins, workspaces and connectors. Stop if ownership is unclear or Detroit names collide. This procedure requires a clean, dedicated target. Preserve unrelated content, access, networking, licensing and system services.
2. Export `DETROIT_HOST` as the Compose host's non-loopback lab IPv4 address, **not** the Edge address. Restrict the five published TCP ports to the approved lab participants. Edge must reach the host. A working login in the opposite direction proves nothing about that path.
3. Choose the history route **before** starting. By default leave `LE_TSDB_URL` unset. Native Edge connectors write five analytics streams and nine sensor series to PostgreSQL, alongside the two event routes. Generate the four SQL dashboards from the checked-in originals:

```bash
export COMPOSE_PROJECT_NAME=detroit-lab-01
export COMPOSE_FILE=docker-compose.yml:compose-appliance.yml
unset COMPOSE_PROFILES LE_TSDB_URL
bun scripts/panels.ts
bun scripts/panels.ts --check >/dev/null
docker compose config --quiet
docker compose config --services
```

Expect only `miravo`, `mqtt`, `postgresql` and `grafana`. If `edge-bind`, `litmus-edge` or `le-setup` appears, stop before `up`. The overlay removes the bootstrap token mount. Grafana can start with empty panels before Edge publishes.

Alternatively, if Grafana can already query `tsdata` over an approved route, set `LE_TSDB_URL`, `LE_TSDB_USER` and `LE_TSDB_PASSWORD` **instead of** unsetting the URL. Skip both `panels.ts` commands. This selects the original dashboards and only two event connectors. Do not open a new appliance port or assume Docker's `litmus-edge:8086` resolves externally.

| Route      | Bundled destination              | Appliance port on `DETROIT_HOST` | Override                |
| ---------- | -------------------------------- | -------------------------------: | ----------------------- |
| OPC UA     | `{asset}.det.acme.internal:4840` |                            14840 | `DETROIT_OPCUA_PORT`    |
| Modbus TCP | `{asset}.det.acme.internal:502`  |                             1502 | `DETROIT_MODBUS_PORT`   |
| Siemens S7 | `{asset}.det.acme.internal:102`  |                             1102 | `DETROIT_S7_PORT`       |
| MQTT       | `mqtt.det.acme.internal:1883`    |                            11883 | `DETROIT_MQTT_PORT`     |
| PostgreSQL | `postgresql:5432`                |                            15432 | `DETROIT_POSTGRES_PORT` |

Use distinct ports. Export the same settings for Compose, the wire check and the offline renderer. Mosquitto alone owns the MQTT alias. Miravo publishes bare values to `mqtt://mqtt:1883` and reconnects after broker loss.

Always run the preflight before Compose publishes any appliance ports, including on later launches. It checks that the host owns the selected IPv4 address and that all five ports are distinct. It cannot prove reachability from Edge. If it fails, correct the exported settings before proceeding.

```bash
bun scripts/appliance-template.ts --preflight && docker compose up -d --build --wait
bun scripts/verify-wire.ts
```

#### Import one complete template

Read the persistent plant identity from the running project. Render to new files outside the checkout:

```bash
umask 077
work=$(mktemp -d)
DETROIT_MIRAVO_ID=$(docker compose exec -T miravo cat /data/miravo/miravo-id)
export DETROIT_MIRAVO_ID
bun scripts/appliance-template.ts --output "$work/preview.json"
```

Review the masked routes, topics, twin bindings and stopped devices. The preview is not an upload. The next command binds ownership, encodes twin units and embeds the **plaintext writer password**. Keep the file private.

```bash
bun scripts/appliance-template.ts --upload-output "$work/upload.json"
```

Use `litmus find "template import"` and the installed command's `--context`. Preview the complete upload on the assigned profile. If supported and approved, apply it **once**. Delete both files with `rm -f "$work/upload.json" "$work/preview.json"` and remove the empty directory with `rmdir "$work"`, including on failure.

Read every component result. Require 11 devices, 11 twin instances, six Detroit workspaces and 16 PostgreSQL connectors for native history (two for direct history). Check workspace locks and twin subscriptions before previewing and starting only the imported simulation devices. Verify their actual readings. An online connector or a successful upload is not proof of delivery.

**Partial, uncertain or policy-blocked import:** stop. Record what succeeded, failed and was skipped. Do not retry the upload, import fragments, run `miravo le apply` over it or bypass a toolkit hold. Reconcile the inventory with the owner. Restore a known clean target before a new commissioning attempt.

## Verify the live plant

Resolve loopback ports in the active project:

```bash
docker compose ps -a
docker compose port miravo 8080
docker compose port grafana 3000
docker compose logs --tail=50 miravo mqtt postgresql
```

Use HTTP for Miravo and Grafana (defaults `8080` and `3000`). Bundled Edge uses HTTPS (`8443`). Set `MIRAVO_PORT`, `GRAFANA_PORT` or `LE_UI_PORT` before launch to change host ports. Bundled `LE_BROKER_PORT` defaults to `4222` for the optional Edge NATS proxy, not plant MQTT. Port publication does not enable the proxy.

The checks below are read-only. Keep the plant running. Import, device activation, incident drills and project retirement are separate operations that require authorization.

### Follow a measurement through Edge

Keep live runs at 1×. Record UTC start, clock skew and run identity. Subscribe before the change. Compare at least two fresh readings, units and receipt times at Miravo, the protocol endpoint, DeviceHub and the twin. Check history only where the signal is stored. Bundled setup samples Miravo, the wire and Edge history separately. For an appliance, run `bun scripts/verify-wire.ts` on the Compose host. It checks changing values on one device per protocol, not every listed signal, the path from Edge or connector delivery.

| Protocol   | Assets                                                 | Compare                                                  |
| ---------- | ------------------------------------------------------ | -------------------------------------------------------- |
| OPC UA     | `cnc-op10`, `cnc-op20`, `robot-transfer`, `robot-pack` | OP10 `vibration_x` (mm/s) and `bearing_temp` (°C)        |
| Modbus TCP | `compressor-001`, `vfd-001`, `genset-001`              | Compressor `header_pressure` (bar)                       |
| S7         | `press-op40`, `chiller-001`                            | Press `oil_temperature` (°C) across multiple cycles      |
| MQTT       | `pump-coolant`, `conveyor-inspect`                     | Pump `elapsed_s` heartbeat and a changing conveyor value |

Check all 11 devices in Edge, including the conveyor separately from the pump probe. For example, match `DET-L01-OP10` to `cnc-op10` and `devicehub.alias.acme_detroit_cnc_op10.vibration_x`. Confirm the OPC UA endpoint and MQTT broker address from the consumer side.

Native PostgreSQL history has [nine raw series](./scripts/history.ts): OP10 bearing temperature and three vibration axes, compressor header pressure, discharge flow and motor current, and chiller supply temperature and target. The other five streams contain derived OEE, energy, health, predictive and anomaly data. Neither press oil temperature nor pump or conveyor readings are raw SQL series. Check those in DeviceHub or enabled Edge history. A derived value does not prove raw delivery.

In the [v1 catalog](./scripts/catalog.ts), only pump `elapsed_s` promises a one-second MQTT heartbeat. With `heartbeatMs: null`, silence means unknown. A fresh read proves health only at receipt. For actual checks supply `subscription: { route, observedMs, good, intervalMs }` on the same topic. Use `null` for an unscheduled interval. An explicit failure or three missed scheduled checks mean stale if previously good, missing if never seen. Other topics cannot refresh a reading. Unknown is an API result, not a v1 recording sample. Keep warming, bad and missing values distinct from zero. Leave source time unknown for plain MQTT and register images. Record observation and ingestion times separately.

### Trace the first pack

Open the Detroit floor in Miravo. The `detroit` flow starts empty. Follow roughing → finishing → transfer → press → inspection → packing. Nominal cycles are 45, 40, 18, 35, 25 and 12 seconds. Allow several minutes for the first good pack. A station waiting for its first piece is not necessarily down.

On a phone, the [Detroit floor](img/detroit-floor.png) shows station counts below the drawing. Choose a station to inspect it, then select **Plant** to return. If you see [No floor for this template](img/floor-unavailable.png), check the Miravo version and confirm the project loaded the Detroit template with its original asset IDs.

- The schedule alternates 400-piece lots of `DET-A` (standard hub) and `DET-B` (hardened hub). Watch for a 60-second stock transfer, 15-minute recipe cleaning and the OP10 tool change every 400 parts. Wear resets on the first changeover sample. The last cut keeps its original wear reading in the part history as it moves downstream.
- Compare the measured diameter with the right recipe: 40 or 42 mm, both ±0.020 mm. Tool wear shifts the cut. Inspection has gauge noise and a recheck band. A pass is not proof of the true dimension. A recheck does not create a second blank.
- The schedule starts Monday at 06:00, fixed **UTC−04:00** all year, not Detroit daylight-saving rules. Shifts start at 06:00, 14:00 and 22:00 daily. Breaks last 15 minutes at 10:00, 18:00 and 02:00. Use `detroitShifts` in `scripts/shifts.ts` to distinguish the run-relative physical shift from fixed-offset and `America/Detroit` civil reporting windows. For accelerated runs, add simulated elapsed time to the catalog start.
- Service times are model assumptions. OP10 starts worn and returns to degraded at its 15-hour service. OP20, robots, press and chiller have separate intervals. Specified failures have repair delays, such as two hours for spindle seizure. A repair is not an instant reset or a guarantee of uptime.

Read `run_id` from a Detroit station during the run and save it as `RUN_UUID`. `robot-pack.last_serial_history` shows only the latest good pack. Inspection can already refer to a reject. For the first pack and scrap, use the private SQLite journal, not the latest row across runs.

Use an authorized, consistent SQLite snapshot as `JOURNAL`. If none is available, defer tracing until the project is already stopped cleanly. Only then can you copy it with `docker compose cp miravo:/data/miravo/journal/serial.sqlite "$JOURNAL"` into a private directory. Do not stop or restart a live plant for a trace. Never copy the open database directly.

On a host with `sqlite3`, run:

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

Expect six ordered completions for a good pack. The second result includes the first reject's cumulative `history`. An empty result means no matching outcome in this snapshot. Never substitute a previous run. Check for sequence gaps and reconcile starts with packed, scrapped and still-active pieces. Do not subtract counters across restarts. Remove the private copy when finished.

### Verify dashboards and event delivery

Check the six Analytics workspaces: `line1-oee`, `downtime-events`, `energy`, `condition-health`, `predictive` and `air-cascade`. Open **Plant Overview**, **Line-1 OEE & Downtime**, **Asset Condition & Predictive** and **Energy & Utilities**. Compare one timestamped value per dashboard with Edge over the same interval. Allow the rolling 60-minute OEE window to fill. Energy per good part needs output. Forecasts need sufficient cutting history.

Use the reader account to check both event routes after an observed stop and recovery:

```bash
docker compose exec -T postgresql psql -U acme_reader -d acme <<'SQL'
SELECT event_id, station, reason, status, started_at, ended_at
FROM downtime ORDER BY started_at DESC LIMIT 10;
SELECT event_id, root_asset, affected_assets, status, started_at, ended_at, lost_parts
FROM correlations ORDER BY started_at DESC LIMIT 5;
SQL
```

For native history, also query `SELECT * FROM sensor_history ORDER BY time DESC LIMIT 10;`. The `acme.detroit.events.downtime` and `acme.detroit.events.correlation` routes append transitions to `downtime_events` and `correlation_events`. The reader views show the last arrival per event ID. They do not resolve out-of-order arrivals or isolate engine runs. Keep original rows intact. Compare event times with insertion times under authorized access if a close appears missing. Bound comparisons to one run and a UTC interval `[start, end)`.

### Compare two incidents with normal production

Only run these disruptive drills in an authorized disposable simulation. For live observation, compare recorded intervals instead.

Record a healthy interval first: stable air, changing samples on all four routes, advancing packs and no unexplained stop. Run one drill at a time outside a planned break. Record trigger and recovery times.

**Loss of air.** In Miravo, inject `valve_leak` on the simulated `compressor-001`. Watch header pressure, then both robot grippers and the press clamp. Check for `gripper_misgrip` and `air_pressure_loss`. Look for one correlated incident and the affected station events. The modeled leak lasts about four minutes. Verify pressure recovery, resumed cycles and the matching closed event. If interrupted, clear only your injected fault in Miravo. Treat lost parts as an estimate. Pressure alone does not prove a leak.

**Loss of telemetry.** Stop only this project's broker. Capture the gap, then restore it even if a check fails:

```bash
docker compose stop mqtt
# Observe both MQTT devices and the other three protocols.
docker compose start mqtt
docker compose ps
```

Expect the pump heartbeat to lapse while independent reads and physical cycles continue. Check the conveyor subscription separately. The four-route check should fail during the gap. Verify fresh MQTT values after reconnect. Do not invent a physical stop or backfill the missing interval.

For longer observations, compare bearing vibration at like loads, coolant flow before CNC temperature changes and peak demand in kW against integrated kWh. The drive supplies the pump. The chiller serves both CNCs. During simulated grid loss, check transfer delay, unmet demand and fuel use. The standby generator supplies essential loads before utilities. Its frequency drop scales with load relative to rated kW (0.8 × rated kVA). `protection_ok` is the remaining frequency margin, not a Boolean. Production requires stable grid return. During a break or off shift, the scheduled state takes priority over `power_loss`.

## Recover or retire a project

- **Bundled Grafana waits:** inspect `docker compose logs le-setup` and license, Stats and Analytics readiness. After a confirmed complete import, repeating `docker compose up -d` checks the matching receipt and resources without replaying the upload. Never delete the receipt. For an interrupted import or workspace lock, inspect the report and restore a matching volume set or start a fresh project.
- **No data:** check the time range, active processors, DeviceHub storage and live twin values. For native SQL, verify the generated dashboards, writer login, reader grants and new rows. For direct history, verify `tsdata` read access from Grafana. A working panel query with no rows is not a live test.
- **Wrong values or a disconnect after filling:** compare the checkout and export. Relative to `3de434e`, the press `state` moved from S7 DB2 byte 1928 to 4040. S7 reserves 256 bytes for the generated `last_serial_history` but exports no tag. Block reads return zeros in that range. It is not writable. Use SQLite instead. Do not reuse an old allocation ledger or edit the original export to match a stale volume.
- **Ownership, login or schema mismatch:** restore the original project, mode, passwords and volume set. Changing environment variables does not rotate initialized PostgreSQL roles. Do not switch history modes on an existing database.
- **Journal write failure:** Miravo pauses and requests shutdown (exit 4). It does not restart automatically. SQLite allows 1,048,576 pages (4 GiB at 4 KiB per page). The journal has no automatic rotation. Check free space, write permissions and the last saved sequence before restarting. Preserve the gap. Monitor `docker stats --no-stream` and disk growth. [Native history](./postgresql/history.sql) budgets about 1.32 million rows/day at 1 Hz, more with faster OP10 publication. Inserts prune rows older than seven days in batches. This does not prune the event store or serial journal.

Only for a separately approved restart test on a disposable project, repeat the appliance preflight if applicable before restarting. Check `docker compose ps`, repeat the four-route proof and time recovery. The plant identity persists. Elapsed time, work in progress and the serial run restart. Keep prior evidence separate. Do not reimport the appliance template.

`docker compose down` preserves named volumes. To return, use the same settings and repeat the launch for your mode, including appliance preflight. Before retiring an appliance project, preview and remove only its authorized test resources through the assigned profile. Verify unrelated inventory and access afterward. Compose cannot undo an external import. Only after verifying the disposable project name and saving needed evidence, use `docker compose down -v` to destroy its volumes.

## Reproduce an offline run

Run one campaign at a time. Each output path must be new. Start small before allocating disk and CPU for a long run:

```bash
runs=$(mktemp -d)
bun scripts/campaign.ts --out "$runs/smoke" --minutes 10
bun scripts/campaign.ts --out "$runs/pair" --pair
for seed in 20261015 20261016 20261017; do
  bun scripts/campaign.ts --out "$runs/day-$seed" --days 1 --seed "$seed"
done
bun scripts/campaign.ts --out "$runs/month" --days 30 --seed 20261015
```

Compare `report.json`, daily balances and `serials.jsonl` by run. Check first pack, first scrap, open work, energy and the paired control versus leak. Estimate 90-day wall hours as `90 / daysPerWallHour` on the measured hardware. Budget storage from observed bytes per day. Sampled heap is not peak host memory. Accelerated runs do not exercise Edge, network delivery or dashboard retention.

For a private audit, compare `scheduled` with `early-insert` (tool replacement during the break), then `healthy` with `bearing` (wear and service). Keep the output private: it includes physical dimensions, intervention times and the later audit of escaped defects.

```bash
for scenario in scheduled early-insert healthy bearing; do
  bun scripts/trace.ts "$scenario" > "$runs/$scenario.json"
done
```

Validate the [recording contract](./scripts/evidence.ts) and replay the supplied observations without starting services:

```bash
bun scripts/recording.ts fixtures/synthetic-v1.json fixture
bun scripts/recording.ts fixtures/commissioning-v1.json live
bun scripts/recording.ts fixtures/edge-v1.json live 2026-12-13T22:53:19.474Z 2026-12-13T22:53:29.474Z
```

The ten-second slice of `edge-v1.json` contains direct Edge broker readings from all four protocols. Four bad S7 polls precede good press readings. The consumer's `receivedAt` becomes `ingestedAt`. Valid polls retain the Edge timestamp in `observedAt`. Failed polls use `receivedAt` for both times and have no measured value. The original source clock is unknown (`sourceAt: null`).

Use `bun scripts/catalog.ts "$RUN_UUID" "$UTC_START" live` with the actual run UUID and ISO UTC start. Keep live, accelerated and fixture clocks separate. Record revision, versions, seed, run ID, time range, digest and gaps. A recording validates only the observations it contains. Share reviewed, sanitized measurements and aggregates only. Keep raw exports, endpoints, credentials, serial traces, intervention labels and simulated true dimensions private.
