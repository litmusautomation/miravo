# le-setup

An init container that bootstraps a fresh Litmus Edge (4.0.x, 4.3 or 4.4) for the AcmePrecision Detroit demo. Runs once, then exits 0.

```mermaid
graph TD
    Start([le-setup]) --> P1["1 · Readiness\nCompose waits for healthy LE\nthen poll GET /boot"]
    P1 --> P2["2 · Auth\nEULA → password → API key"]
    P2 --> P3["3 · License activation\n(optional, non-fatal)"]
    P3 --> P4["4 · Analytics + Stats\nPoll GetGroups + GET /stats/tsdb"]
    P4 --> P5["5 · Template import\nDeviceHub · Twins · Analytics · Integration"]
    P5 --> P6["6 · Verify devices\nStart stopped devices\nHeal unhealthy OPC UA\n(stopped or disconnected)"]
    P5 --> P7["7 · Wait for analytics groups"]
    P6 --> P8["8 · Release group locks"]
    P7 --> P8
    P8 --> P9["9 · Grafana DB user\nread-only on tsdata"]
    P9 --> Done(["Exit 0\nwrites EDGE_API_TOKEN"])

    style Start fill:#58a6ff,stroke:#58a6ff,color:#0d1117
    style Done fill:#3fb950,stroke:#3fb950,color:#0d1117
    style P1 fill:#0d1117,stroke:#58a6ff,color:#c9d1d9
    style P2 fill:#0d1117,stroke:#d29922,color:#c9d1d9
    style P3 fill:#0d1117,stroke:#d29922,color:#c9d1d9
    style P4 fill:#0d1117,stroke:#bc8cff,color:#c9d1d9
    style P5 fill:#0d1117,stroke:#3fb950,color:#c9d1d9
    style P6 fill:#0d1117,stroke:#3fb950,color:#c9d1d9
    style P7 fill:#0d1117,stroke:#bc8cff,color:#c9d1d9
    style P8 fill:#0d1117,stroke:#bc8cff,color:#c9d1d9
    style P9 fill:#0d1117,stroke:#d29922,color:#c9d1d9
```

Each step retries with exponential backoff.

**Step 1 — Readiness** polls LE until all services are up.

**Step 2 — Auth Bootstrap** accepts the EULA, sets the admin password, and creates (or looks up) the API key. Already-completed steps are skipped on re-runs.

**Step 3 — License Activation** is optional and non-fatal. If `LITMUS_EDGE_LICENSE_KEY` is set and activation fails, setup continues on the built-in trial license.

**Step 4 — Analytics + Stats Service Wait** confirms both services are ready before the template is uploaded. Uploading before analytics is up causes device groups to be silently skipped. Uploading before Stats is up causes the DM import to fail fast and retry.

**Step 5 — Template Import** uploads the Litmus Edge template: the 11 plant devices with their DataHub storage settings, the Digital Twin models and instances, the six Analytics workspaces with their state variables, and the two Integration PostgreSQL connectors, whose masked passwords are filled in from `PLANT_EVENTS_PASSWORD`. The template stores the devices stopped, so they start in step 6 after the twins exist and every twin receives each tag's first value. Shared certificate fields are stripped from OPC-UA devices before import to prevent connection failures. Device connection errors at import time are non-fatal. LE reconnects once hosts are reachable.

**Step 6 — Verify Devices** checks every imported device after DM finishes. Stopped MQTT / Modbus / S7 devices get a plain `StartDevices`. OPC UA devices must be both "running" and "connected", as verified by live `RegistersStates` probes. Any unhealthy OPC UA device (stopped or disconnected) gets the Miravo CLI heal path (`Stop → wait → Start`, then poll until at least one sampled register returns `OK`) so healthy non-OPC UA drivers are never bounced.

**Step 7 — Analytics Groups Wait** polls until all analytics groups from the template are available. Groups appear asynchronously, typically within 10 to 30 seconds of upload. This runs in parallel with Step 6 after the template import finishes.

**Step 8 — Release Group Locks** releases the edit locks placed on analytics groups during import so the admin can modify them in the LE UI.

**Step 9 — Grafana DB User** creates the time-series database user Grafana uses to read data (`LE_TSDB_USER`, READ on `tsdata`), if it doesn't exist. On success, writes `EDGE_API_TOKEN` to `/data/.env` in the bootstrap volume.

## Configuration

| Variable                  | Default                  | Description                                                                                                              |
| ------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `LE_HOST`                 | `litmus-edge`            | LE hostname                                                                                                              |
| `LE_PORT`                 | `443`                    | LE HTTPS port                                                                                                            |
| `LE_ADMIN_PASSWORD`       | _(required)_             | Admin password to set; must differ from LE's default `litmusedge`. The compose file supplies `Miravo@Demo1` for the demo |
| `LE_API_KEY_NAME`         | `miravo-demo`            | Name for the generated API key                                                                                           |
| `LE_TEMPLATE_PATH`        | `/data/le-template.json` | Path to the Litmus Edge template                                                                                         |
| `LITMUS_EDGE_LICENSE_KEY` | _(unset)_                | Optional license key (`NNNN-NNNN-NNNN-NNNN`). If unset or activation fails, trial license used                           |
| `LE_TSDB_USER`            | `grafana`                | Time-series database user created for Grafana (READ on `tsdata`)                                                         |
| `LE_TSDB_PASSWORD`        | _(required)_             | Password for that user. The compose file supplies `Miravo@Demo1`                                                         |
| `PLANT_EVENTS_PASSWORD`   | _(required)_             | PostgreSQL password the Integration connectors write plant events with. The compose file passes `POSTGRES_PASSWORD`     |

## Usage

```bash
docker compose up
```

Override defaults by creating a `.env` file before starting:

```bash
LE_ADMIN_PASSWORD=YourStrongPassword1!
LITMUS_EDGE_LICENSE_KEY=1234-5678-9012-3456
```

On success, le-setup writes the generated API token to the `detroit-v2-le-bootstrap` Docker volume, outside the checkout. Miravo mounts the volume read-only and uses the token to save the Litmus Edge target in its console. Grafana starts after le-setup exits 0.

To run standalone:

```bash
docker build -t le-setup .
docker volume create le-bootstrap
docker run --rm \
  -e LE_HOST=192.168.1.100 \
  -e LE_ADMIN_PASSWORD=YourPassword1! \
  -e LE_TSDB_PASSWORD=YourPassword1! \
  -e PLANT_EVENTS_PASSWORD=YourPassword1! \
  -v ./le-template.json:/data/le-template.json:ro \
  -v le-bootstrap:/data \
  le-setup
```

## Idempotency

All steps are safe to re-run. On a second `docker compose up`:

- EULA, password, and API key already set → skipped
- Template components already imported → "already exist" treated as success
- Analytics groups already present → wait and lock release are applied again (safe)
- Grafana DB user already present → left alone
- Devices already running → left alone
- Stopped non-OPC UA devices → started again
- Unhealthy OPC UA devices → healed with targeted stop/start retries until register state is `OK`

## Troubleshooting

**le-setup exits non-zero / restarts loop**

Check logs: `docker logs le-setup`. Common causes:

| Symptom                                                   | Cause                                                          | Fix                                                                                            |
| --------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `readiness/boot: timed out after 300000ms`                | LE took more than 5 minutes to boot                            | Check `docker logs litmus-edge`; increase memory/CPU allocation                                |
| `login failed with both configured and default passwords` | Wrong `LE_ADMIN_PASSWORD`                                      | Verify the password; delete the `detroit-v2-le-data` volume and restart to wipe LE state                  |
| `driver "X" not found in LE`                              | Template references a driver not installed in this LE build    | Check DeviceHub → Drivers in the LE UI                                                         |
| `failed to write /data/.env`                              | Bootstrap volume is missing or not writable                   | Mount a new named volume at `/data` so Docker initializes it from the setup image.             |
| Analytics groups timeout                                  | Analytics or Stats wasn't ready when the template was uploaded | Restart le-setup: `docker compose restart le-setup`                                            |

**Grafana never starts**

Grafana depends on `le-setup` completing successfully. If le-setup exhausts its `restart: on-failure:3` restarts, Grafana stays stopped. Fix the underlying le-setup failure, then:

```bash
docker compose restart le-setup
# Once le-setup exits 0:
docker compose up grafana
```

**Analytics groups remain locked**

If Step 8 (Release Group Locks) failed, groups stay locked. Release them manually: LE UI → Analytics → select group → Checkout.

---

End-to-end tested version: **Litmus Edge 4.4.2**
