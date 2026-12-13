# Miravo × Litmus Edge: AcmePrecision Detroit

![Plant Overview in Grafana: line OEE, demand, asset health and the live downtime log](./img/plant-overview.png)

A machining plant, connected to Litmus Edge the way a real one is. Miravo (pronounced `mih-RAH-voh`), an open-source factory simulator, runs the AcmePrecision plant in Detroit: a six-station machining and assembly line with its shop air, process cooling and standby power. [Litmus Edge](https://litmus.io), the leading edge data platform for scaling Industrial AI, connects to it over four protocols, puts every asset in context, and computes the plant's KPIs at the edge.

```bash
git clone --depth 1 https://github.com/litmusautomation/miravo.git && \
  cd miravo/examples/miravo-litmus-edge-dfd && \
  docker compose up
```

One plant, one Edge, 11 assets, 4 protocols. Line OEE, downtime with its real cause, energy per part, asset health, remaining useful life and root-cause correlation, all computed by Litmus Edge Analytics.

---

## What runs

```mermaid
flowchart LR
  subgraph plant["Miravo · AcmePrecision Detroit"]
    direction TB
    prod["Production · Line-1<br/>2 CNC · 2 robots · press · inspection"]
    util["Utilities<br/>compressor · chiller · coolant pump + VFD · genset"]
  end
  subgraph le["Litmus Edge"]
    direction TB
    dh["DeviceHub<br/>OPC UA · Modbus TCP · MQTT · S7"]
    dt["Digital Twins<br/>UNS context per asset"]
    an["Analytics<br/>6 workspaces"]
    ts[("Time-series DB")]
    int["Integration<br/>PostgreSQL connector"]
    dh --> dt --> an
    dh --> ts
    an --> ts
    an --> int
  end
  plant -- "OPC UA · Modbus · MQTT · S7" --> dh
  int --> pg[("PostgreSQL<br/>plant events")]
  ts --> gf["Grafana<br/>4 dashboards"]
  pg --> gf
```

| Service       | URL                    | Credentials          |
| ------------- | ---------------------- | -------------------- |
| Grafana       | http://localhost:3000  | admin / Miravo@Demo1 |
| Litmus Edge   | https://localhost:8443 | admin / Miravo@Demo1 |
| Miravo console | http://localhost:8080 | admin / Miravo@Demo1 |
| Litmus Edge message broker | localhost:4222 (TLS) | admin / a NATS access account key (see below) |

The message broker is off until you turn it on: enable the Edge's NATS proxy, create a NATS access account and grant it read (and write, if needed) on the topics you want, then connect over TLS (self-signed certificate) as `admin` with that account's key. An Edge API token does not work as the broker password.

If a port is in use on your host, set `GRAFANA_PORT`, `LE_UI_PORT`, `LE_BROKER_PORT` or `MIRAVO_PORT`, in the shell or in a `.env` file next to `docker-compose.yml` (for example `GRAFANA_PORT=3001 docker compose up`). They change only the host side; inside the stack nothing changes.

---

## Quick start

**Requirements:** Docker Engine 24+, Docker Compose v2 and about 6 GB of free RAM. Runs on amd64 and arm64 (Apple Silicon).

Run `docker compose up` from `examples/miravo-litmus-edge-dfd` in a full Miravo checkout. Compose builds Miravo from the repository root and tags it `miravo-detroit:<version>-local`. A sparse checkout of the demo alone lacks the source files for this build.

To skip the Miravo build, set `MIRAVO_IMAGE` to an image built from the same revision so the models match the bundled Edge addresses. Compose uses the local image or pulls it if missing. It never tags a checkout build with your override.

```bash
MIRAVO_IMAGE=company/miravo:verified docker compose up
```

For the standalone **0.17.0** demo, use the entire `examples/miravo-litmus-edge-dfd` directory from the `v0.17.0` release and run `docker compose up` there. That version pins the matching published images. Do not use its Miravo image with this checkout's export.

The original demo was verified end to end on **Litmus Edge 4.4.2**. By default, Compose uses the public registry's `latest` tag, which can point to an older release. To run 4.4.2, download the Docker image for your architecture from [Litmus Central Product Downloads](https://portal.litmus.io/downloads). Load the archive and use the image name that `docker load` prints:

```bash
docker load -i <path-to-downloaded-image-archive>
LE_IMAGE=litmusedge-std-docker:4.4.2 docker compose up
```

`le-setup` configures Litmus Edge on first boot: it accepts the EULA, sets the admin password, imports the demo template (devices, twins, analytics, connectors), starts the devices and creates the read-only database user Grafana uses. Allow 2 to 3 minutes for setup after the images finish downloading and building. Grafana opens on **Plant Overview** once setup is done; the KPIs fill in over the first few minutes as the 60-minute windows build up.

### Litmus Edge license

The demo runs without a license key on the [renewable two-hour trial](https://docs.litmus.io/litmusedge-v3/developer-edition-2-hour-trial). If the trial expires, follow the renewal instructions in Litmus Edge. To use a license key, set `LITMUS_EDGE_LICENSE_KEY` in a local, gitignored `.env` next to `docker-compose.yml` before running `docker compose up`.

Request a license key at [portal.litmus.io](https://portal.litmus.io).

---

## The 5-minute demo

1. **The plant is connected.** Open Litmus Edge → **DeviceHub**. Eleven devices, each a real controller type: the CNCs and robots on OPC UA, the utility PLCs on Modbus TCP, Siemens S7 PLCs on the press and the chiller skid, and two retrofit vibration sensors (inspection conveyor, coolant pump) publishing plain values over MQTT. Each controller has its own plant hostname and standard port (`cnc-op10.det.acme.internal:4840`, `genset-001.det.acme.internal:502`, `press-op40.det.acme.internal:102`); the sensors publish to the plant broker `mqtt.det.acme.internal`. Nothing is mapped by hand: `miravo le apply` created every device and tag from the plant model.
2. **The data has context.** Open **Digital Twins**. Every asset is a twin carrying its live measurements together with its place in the plant (`AcmePrecision / Detroit / Production / Line-1`). Analytics reads the twins, not raw tags.
3. **The edge computes the KPIs.** Open **Analytics**. Six workspaces, one per question a plant manager asks:

   | Workspace          | What it computes                                                                                              |
   | ------------------ | ------------------------------------------------------------------------------------------------------------- |
   | `line1-oee`        | Rolling 60-minute availability, performance, quality and OEE per station and for the line (constraint: OP10) |
   | `downtime-events`  | Every station stop as an event with its real cause: the fault code, the break or changeover, starved, blocked |
   | `energy`           | Demand per asset and area, energy integrated over time, kWh per good part                                     |
   | `condition-health` | 0–100 health per critical asset against ISO 10816-3 vibration zones and alarm limits, plus 3.5-sigma anomaly detection on six signals |
   | `predictive`       | Least-squares trends on spindle vibration and tool wear: hours until the bearing limit and until tool change  |
   | `air-cascade`      | Root cause across controllers: a shop-air pressure drop that stops the press and robots becomes one incident   |

4. **Grafana shows the plant.** **Plant Overview** has line OEE, parts per hour, demand, the lowest asset health, open stops and the live downtime log. The OP10 roughing spindle started this shift with a worn bearing, so it is already the worst asset. **Asset Condition & Predictive** shows its vibration in ISO 10816-3 zone C, the anomaly band around it, and the hours left before each CNC needs a tool change. When the bearing takes its next step of wear, the vibration trend turns significant and the bearing forecast counts down the hours to the 7.1 mm/s trip level.
5. **Break the shop air.** In the Miravo console (http://localhost:8080), open `compressor-001` and inject `valve_leak`, or run `docker exec miravo miravo inject compressor-001 valve_leak`. Within a minute:
   - the compressor header falls from about 8 bar to about 3 bar (**Energy & Utilities → Shop air**);
   - the robots start misgripping and the press loses clamping: `gripper_misgrip` and `air_pressure_loss` stops appear in the downtime log, and the line stops (**Line-1 OEE & Downtime → Station state**);
   - Litmus Edge opens an **air incident** that names `compressor-001` as the root cause and lists every affected station. When the leak stops after about 4 minutes, the incident closes with its duration and the parts lost.

   The compressor PLC, the press and the robots never talk to each other. Litmus Edge correlates their data.

As the plant runs, it simulates three shifts with breaks and tool changeovers, tool wear that builds up and resets at each tool change, short minor stops (jams, misfeeds) on the CNCs, press and conveyor, a spindle bearing that keeps degrading, and faults that occur on their own as assets age. Planned maintenance services the aging assets (OP10 every 15 h, restoring it to degraded, plus OP20, both robots, the press and the chiller), so the plant keeps producing instead of stopping on a terminal failure. In a 10-day simulation at the demo's seed, no asset failed for good and line OEE averaged about 85% (hourly 60-96%).

---

## What Miravo simulates

| Area       | Asset              | Model                    | Protocol   | Notes                                             |
| ---------- | ------------------ | ------------------------ | ---------- | ------------------------------------------------- |
| Production | `cnc-op10`         | cnc-spindle              | OPC UA     | OP10 roughing, line constraint (45 s), worn bearing |
| Production | `cnc-op20`         | cnc-spindle              | OPC UA     | OP20 finishing                                    |
| Production | `robot-transfer`   | industrial-robot         | OPC UA     | Vacuum gripper on shop air                        |
| Production | `press-op40`       | hydraulic-press          | Siemens S7 | Press-fit on an S7-1500; clamps with shop air     |
| Production | `conveyor-inspect` | belt-conveyor            | MQTT       | Inspection; retrofit sensor                       |
| Production | `robot-pack`       | industrial-robot         | OPC UA     | Packing arm on shop air                           |
| Utilities  | `compressor-001`   | air-compressor           | Modbus TCP | 4,500 operating hours                             |
| Utilities  | `chiller-001`      | industrial-chiller       | Siemens S7 | Machine coolant; packaged skid with its own PLC   |
| Utilities  | `pump-coolant`     | centrifugal-pump         | MQTT       | Coolant loop; speed set by `vfd-001`              |
| Utilities  | `vfd-001`          | variable-frequency-drive | Modbus TCP | Drives the coolant pump                           |
| Utilities  | `genset-001`       | diesel-generator         | Modbus TCP | Standby power                                     |

The plant is [`miravo/acme-detroit/acme-detroit.miravo.yaml`](./miravo/acme-detroit/acme-detroit.miravo.yaml). The six production assets run as one serial line with buffers between stations, so starvation, blocking, scrap and the line's OEE come from the material flow itself. The models are part of Miravo's built-in catalog; explore them, or build your own plant, at [miravo.litmus.io](https://miravo.litmus.io).

---

## How the template was built

The bundled `le-setup/le-template.json` targets a fresh plant. Miravo assigns Modbus registers on startup and keeps allocations during live changes. S7 saves its allocation ledger across restarts. A retained ledger keeps existing offsets and appends new members, so its addresses can differ from the bundled map.

This checkout uses new `detroit-v2-*` volumes for Miravo, Edge and first-boot setup. It leaves earlier volumes intact and reuses the PostgreSQL event store. To keep an existing plant, use its live address map rather than importing this fresh export over it.

To refresh registers and dynamic twin bindings after changing built-in members, run these commands from the demo directory in a checkout with Bun dependencies installed:

```bash
bun scripts/refresh-registers.ts
bun test ../../packages/cli/src/lib/le/litmus-demo-addresses.test.ts
```

The script preserves existing IDs and does not connect to Edge. For a different set of devices or twin models, start with a new export instead:

1. Start a clean Litmus Edge and the plant (`miravo start -t ./miravo/acme-detroit/acme-detroit.miravo.yaml --opcua --modbus --s7`).
2. `miravo le apply --target <edge> -t ./miravo/acme-detroit/acme-detroit.miravo.yaml`: DeviceHub devices and tags, twin models and twin instances.
3. Build the Analytics workspaces and the two Integration PostgreSQL connectors (topics `acme.detroit.events.downtime` and `acme.detroit.events.correlation`), and enable DataHub storage on the devices.
4. Download the template from **System → Device Management → Template**, selecting the devices, connectors, the six Analytics workspaces and the Digital Twins.
5. `bun scripts/clean-le-template.ts <downloaded.json>`: points each device at its controller hostname (`{asset}.det.acme.internal`, MQTT at `mqtt.det.acme.internal`, all aliases of the `miravo` service) and connectors at `postgresql`, resets the Analytics state variables, drops OPC UA session certificates and processors left outside any workspace, and stores the devices stopped, so `le-setup` starts them once the twins exist.

See [`le-setup/README.md`](./le-setup/README.md) for what the setup container does on first boot.

---

## Troubleshooting

- **Grafana doesn't start.** It waits for `le-setup` to finish. Check `docker logs le-setup`; see the [le-setup troubleshooting table](./le-setup/README.md#troubleshooting).
- **Panels say "No data" right after start.** OEE and kWh per part need a few minutes of production; the predictive forecasts need 20 minutes of cutting history.
- **Devices show as disconnected in DeviceHub.** The plant may still be starting. `le-setup` retries the OPC UA devices; `docker compose restart le-setup` reruns it safely.

[Miravo](https://miravo.litmus.io) is open source. Learn more about Litmus Edge at [litmus.io](https://litmus.io).
