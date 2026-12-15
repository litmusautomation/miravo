# Bundled Detroit Edge setup

```mermaid
flowchart LR
  Plant[Miravo plant identity] --> Bind[edge-bind]
  Bind --> Edge[Bundled Edge]
  Edge --> Setup[le-setup]
  Plant --> Setup
  Setup -->|verify fresh history as acme_reader| SQL
  Edge -->|16 native connectors| SQL[(PostgreSQL)] --> Grafana
  Business -->|orders and receipts| SQL
  Setup -->|private token volume| Plant
```

Start with [the local demo](../README.md#start-the-bundled-edge). `le-setup` is a one-shot Compose service for a new, disposable simulation. It can accept terms, configure accounts, import resources and start devices. It is not a standalone installer or a recovery tool for an existing Edge. The installer handles the service names, PostgreSQL provider UUID, protected passwords and uppercase device IDs returned by Edge 4.4.2. It checks the active MQTT address and TLS settings even when Edge omits duplicate export fields.

For an [assigned development appliance](../operations.md#connect-an-assigned-development-appliance), the overlay excludes `edge-bind`, bundled Edge and `le-setup`. Run `bun scripts/appliance-template.ts --preflight` from the example directory before publishing ports. Both preview and upload include all 16 PostgreSQL routes regardless of `LE_TSDB_URL`. For older installations, [upgrade SQL and reconcile Edge](../operations.md#upgrade-an-owned-database) separately.

## What happens on first boot

1. The [plant entrypoint](../miravo/entrypoint.sh) locks the plant home and records the project, mode and plant UUID. `edge-bind` checks the bootstrap volume and binds the empty Edge data volume to the plant before Edge boots. Start with new volumes for every service.
2. `le-setup` takes a separate exclusive lock on the bootstrap directory. The operating system releases the lock on exit. The ownership records persist. Both the first-boot client and Edge require authorization to accept the terms (`LE_ACCEPT_EULA=Y`).
3. Setup waits for Edge, establishes the admin account and saves the API key privately. Optional activation can fail with a warning. Verify the license in Edge. Setup waits for Analytics and Stats, then checks changing Miravo readings and independent samples on all four protocols.
4. Setup binds a private copy of the [export](./le-template.json) to the plant and fills in the PostgreSQL writer password. It imports stopped devices, twins, six Analytics workspaces, two event connectors and 14 [history connectors](./history.ts). All 16 connectors write to PostgreSQL. It records upload acknowledgement and individual workspace checkouts. It checks ownership before releasing import locks.
5. Setup verifies the device inventory and register mappings before activation. It starts stopped devices. A running OPC UA device qualifies for a targeted restart only after repeated failures across three distinct registers and a final check. Missing or unknown samples do not establish failure.
6. Setup configures the `tsdata` reader for optional exploration and checks fresh, changing samples in Edge history on each protocol. It reads successful MQTT string samples from `value_str`. The numeric `value` field can contain zero even while the pump is running.
7. Setup connects read-only to PostgreSQL as `acme_reader` using `POSTGRES_READER_PASSWORD`. It requires usable samples from nine sensor and five KPI streams after activation and within the last 90 seconds. Check the missing stream names in `postgres/history`, source activity, processor switches and connector mappings. A quiet or warming source can delay or fail verification.
8. Setup attempts to write the token to `/data/.env` in the private bootstrap volume. Miravo reads it to save the **Litmus Edge Demo** target.

The local demo waits for setup and the order service before starting Grafana. The base stack starts Grafana once PostgreSQL is healthy. Use it to diagnose missing data or a pending request. Require setup exit 0 separately. History checks do not verify every twin, dashboard or event route. [Check delivery separately](../operations.md#verify-the-live-plant).

## If setup stops

From the example directory, with the original project settings, inspect `docker compose ps -a` and `docker compose logs --tail=80 edge-bind le-setup`. Keep logs private. Setup has a ten-minute deadline and no automatic restart.

- **Ownership or lock conflict:** check for another process and verify the original project, mode and complete volume set. Never remove markers, replace one volume or force a lock.
- **Readiness or authentication failure:** check the installed drivers, license, service health and original account settings. Preserve the saved key and receipt. Changing environment variables does not repair an initialized account.
- **Interrupted import or checkout:** compare the receipt with the actual inventory. Setup can retry reads and resume acknowledged work. It does not replay an uncertain upload or assume that a matching name proves ownership. A legacy attempt requires read-only reconciliation. Leave disputed locks in place.
- **Unresolved mismatch:** preserve the project for investigation. Use a separate fresh project for a new authorized attempt. Do not run setup against another target.
