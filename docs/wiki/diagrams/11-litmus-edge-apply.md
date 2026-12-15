# Litmus Edge Apply / Cleanup

User docs: https://miravo.litmus.io/docs/cli/integrations. Implementation notes: `docs/wiki/04-cli.md` (Litmus Edge integration). Flags: `miravo le apply --help`, `miravo le cleanup --help`.

## Apply Flow

```mermaid
sequenceDiagram
    participant CLI as miravo le apply
    participant Catalog as Local Catalog
    participant LE_DH as LE DeviceHub
    participant LE_DT as LE Digital Twins

    CLI->>Catalog: Load template YAML + referenced models
    CLI->>CLI: Resolve protocol (--protocol flag or template config, default: opcua)
    CLI->>CLI: Build desired state (devices, tags, models, assets)
    CLI->>LE_DH: ListDriverGroups (resolve driver UUIDs by name)
    CLI->>LE_DH: ListDevices (existing state)
    CLI->>LE_DT: ListModels (existing state)
    CLI->>LE_DT: ListDynamicAttributes (verify existing model bindings)
    CLI->>LE_DT: ListInstances (existing state — degraded: warns + treats as empty)
    CLI->>LE_DH: ListRegisters (per existing managed device, to detect unchanged)
    CLI->>LE_DT: ListStaticAttributes + ListParameters (per existing instance, to detect unchanged)
    CLI->>CLI: Build plan (create/update/noop/blocked per resource)

    Note over CLI: Dry-run stops here

    Note over CLI: Resources already matching the desired state plan as noop and are never written

    loop Each device (create or update)
        CLI->>LE_DH: CreateDevice / UpdateDevice (with ownership markers)
    end
    loop Each device's tags
        CLI->>LE_DH: DeleteDeviceRegisters (clear existing)
        CLI->>LE_DH: CreateRegisters (recreate all)
    end
    loop Each model marked create
        CLI->>LE_DT: ImportModel (LE DT JSON)
        CLI->>LE_DT: CreateStaticAttributes (ownership markers — best-effort)
    end
    Note over CLI,LE_DT: Matching model bindings plan as noop. Incompatible bindings block writes.
    loop Each DT instance
        CLI->>LE_DT: CreateInstance / UpdateInstance
        CLI->>LE_DT: CreateStaticAttributes (ownership markers — best-effort)
        CLI->>LE_DT: TransactionalInstanceUpdate (param sync: device binding)
    end
```

## Cleanup Flow

```mermaid
sequenceDiagram
    participant CLI as miravo le cleanup
    participant LE_DH as LE DeviceHub
    participant LE_DT as LE Digital Twins

    CLI->>LE_DT: ListModels + ListStaticAttributes (build managed model ID set)
    CLI->>LE_DH: ListDevices (find managed via MetaData)
    CLI->>LE_DT: ListInstances + ListStaticAttributes (find managed; fallback to parent model ID)

    Note over CLI: A model still used by an instance outside the plan is blocked up front (exit 1, Fix: remove instances first)

    Note over CLI: Build reverse-order deletion plan

    loop Managed DT instances
        CLI->>LE_DT: DeleteInstance
    end
    loop Managed models
        CLI->>LE_DT: DeleteModel
    end
    loop Managed devices
        CLI->>LE_DH: DeleteDeviceRegisters
        CLI->>LE_DH: DeleteDevices
    end
```

## Ownership Markers

Miravo only modifies or deletes resources carrying its markers.

```mermaid
graph LR
    subgraph DeviceHub
        D[Device MetaData]
        D --> DM1["miravo = miravoId:templateId:assetId"]
        D --> DM2[uns_path]
    end
    subgraph Digital Twins
        M[Model Static Attrs]
        M --> MM1["miravo = miravoId:templateId"]
        M --> MM2[uns_path placeholder]
        I[DT Instance Static Attrs]
        I --> IM1["miravo = miravoId:templateId:assetId"]
        I --> IM2[uns_path]
    end
```

The `miravo` marker packs the Miravo instance id (one per `MIRAVO_HOME`), the template ID (filename stem, for example `smart-factory`, not the display name; `@standalone` for a spawned asset) and, on devices and instances, the asset id. The protocol is read from the device's `DriverID`. A resource without a parseable `miravo` marker is not Miravo's. Cleanup matches instance + template id, or instance + asset id, so another instance's resources (even from the same template and factory name) are never touched unless the cleanup spans all instances (`instances: "all"`, `--all-instances`). Apply is the same guard in reverse: a device or DT instance carrying another instance's id or template's marker is a blocker naming the owner (an unmarked one falls under `--if-unmanaged`), and cleanup blocks, rather than deletes, any model or instance whose markers could not be read. The Console sends `{templateId}` or `{assetId}` of something running; apply refuses anything not running.

## Resource Mapping

```mermaid
graph TD
    MI[Miravo Asset] -->|1:1| LED[LE Device]
    MI -->|1:1| LEI[LE DT Instance]
    MM[Miravo Model] -->|1:1| LEM[LE DT Model]
    LED -->|1:N| LET[LE Tags/Registers]
    LEI -->|param: device| LED
```

## Plan States

```mermaid
stateDiagram-v2
    [*] --> create: resource not on LE
    [*] --> update: resource exists + managed
    [*] --> noop: resource exists and stays unchanged
    [*] --> blocked: unmanaged collision / missing driver / bad endpoint / model still used (cleanup)
    create --> executed
    update --> executed
    noop --> [*]: skip mutation
    blocked --> [*]: skip
```

## Protocol Scope Resolution

Each asset assignment resolves to exactly one protocol, nearest scope wins: asset `protocol_scope`, line, area, template `protocols` keys, then the `--protocol` flag, then default `opcua`.

A scope listing several protocols (for example `[mqtt, opcua]`) resolves to `opcua` when it is in scope; otherwise `le apply` fails with `Re-run with --protocol ...`. Without `--protocol`, `le apply` applies each asset on its own protocol and `le export template` writes one file set covering every asset and prints per-protocol counts (`commands/le/export-template.ts`). An explicit `--protocol` skips assets whose scope excludes it; both commands then warn with the skipped count (`skippedAssets` from the planner) and a Fix: omit `--protocol`, or run `--protocol` per remaining protocol.

When a template declares `protocols`, `miravo start` auto-enables those adapters (foreground and detached); CLI flags still override (`--no-mqtt` wins).

## Modbus Address Planning

Offline planning uses the same pure allocator as the runtime adapter (`packages/protocols/modbus/src/register-allocator.ts`; layout rules in `docs/wiki/09-modbus-adapter.md`), after adding the runtime's injected station members, and allocates all Modbus-scoped assets in template order before export filters apply. Plant-flow stations get their production, lot and stage-specific members before tag planning, including `SERIAL_MEMBERS` only for flows with `serials`. Modbus exposes the numeric sequences and product ID, not the JSON history. Regenerate exports after changing models or switching a line to a tracked flow. A shared twin binds only tags published by every participating asset and route, including filtered stations and spares. Implicit scope follows the selected protocol. Declare `protocol_scope` per asset before mixed imports. Reuse requires matching live dynamic attributes, not just the same model name. A CLI guard test compares every address in `examples/miravo-litmus-edge-dfd/le-setup/le-template.json` with planner output.

LE Modbus TCP `count` is the number of values, not the register span. Miravo scalar tags use `count: 1` and let `valueType` set the width (Float/Double/Int32/UInt32 take two registers). In LE, `count > 1` returns an array.

When the Console applies against a running Miravo, it uses the live manifest addresses for matching assets instead of a fresh standalone layout; if the asset is not exposed on the requested protocol, apply suggests spawning it with that protocol. Dry-run preview and live apply share the same payload builders. The Console dialog loads the dry-run plan when it opens, from the Factory Integrations tab (one row per running template or asset, per target); there is no separate dry-run checkbox.

## Controller Hostnames

`resolveSourceHost` (`le-endpoint.ts`) replaces `{asset}` in the source hostname with each device's asset id, and with `mqtt` for MQTT devices, which share the plant broker. Template and standalone planning both use it, so dry-run parity holds. It refuses an asset id that is not a hostname label (letters, digits and inner hyphens, at most 63 characters). Without `{asset}`, every device dials the same host. The Litmus Edge demo uses `{asset}.det.acme.internal` with matching Docker network aliases on the `miravo` service.

## S7 Address Planning

S7 assets map to the `Siemens S7` driver: one DB per asset, `DB` tags at byte offsets and `DB(bit)` tags at byte × 10 + bit. Apply against a running factory reads DB numbers and offsets from the live manifest, which reflects the durable ledger. Offline export uses `planS7Layout` (`packages/protocols/s7/src/layout.ts`), the layout an empty ledger assigns: assets sorted by id get DB 1..n, and each asset's members, sorted by name, start on even bytes. A factory whose ledger kept removed members can differ, so apply S7 from the running factory. A single-model apply refuses S7 for an asset that is not running, since its DB number is assigned when it starts. The tag CSV adds a `DB` column, and its `pollingInterval` is in seconds.

S7 reserves the generated `last_serial_history` slot but omits the tag. Rebuild the press and generator maps from the matching checkout. On a fresh Detroit map, `press-op40.state` moved from DB2 byte 1928 to byte 4040. Use the running manifest for a reused ledger.

## Detroit observation paths

```mermaid
flowchart LR
    UI[Detroit presenter] -->|authenticated drill| P
    UI -->|session outcomes| AUD[(Presenter audit)]
    P[Miravo: one coupled plant] -->|OPC UA, S7, Modbus TCP| D[Edge DeviceHub]
    P -->|plain MQTT| M[Mosquitto] --> D
    P -->|lot requests and completions| J[(SQLite journal)]
    J -->|read only| B[Business simulator]
    B -->|release JSON| P
    D --> T[Digital Twins] --> A[Six Analytics workspaces]
    A -->|two event and five KPI streams| Q[(PostgreSQL)]
    D -->|nine sensor series| Q
    Q -->|event evidence| B
    B -->|orders, inventory and service proposals| Q
    Q -->|read only| G[Grafana: eight dashboards]
```

Both Detroit import paths assign fictional manufacturers and distinct equipment serials to twin instances. Bundled setup adds these values to the upload copy so existing import receipts stay valid.

The local demo starts Grafana after Edge setup succeeds and the order service is healthy. Compose waits for Grafana to respond.

The [example setup and appliance instructions](../../../examples/miravo-litmus-edge-dfd/README.md) distinguish bundled first boot from offline address remapping. The bundled project owns fresh volumes and separates plant and operations networks. `edge-bind` checks ownership before bundled Edge boots. The appliance overlay skips `edge-bind`, bundled Edge and setup. Run `bun scripts/appliance-template.ts --preflight` from the example directory before publishing appliance ports. It binds OPC UA, Modbus, S7, MQTT and PostgreSQL on `DETROIT_HOST` ports 14840, 1502, 1102, 11883 and 15432 by default. Both modes use the `plant-events` PostgreSQL data source for every dashboard. An optional direct Edge history connection is for exploration only. Both preview and upload include all 16 PostgreSQL connectors. Bundled setup checks fresh delivery on 14 history streams as `acme_reader`. Grafana starts with healthy PostgreSQL even if setup or business fails.

`acme` writes Edge streams. `detroit_business` records a material debit at the first station and a shipment at a good pack, once per serial. An order completes only when consumption and total dispositions (shipped plus scrapped) both equal quantity. `ops_service` shows proposals, not repairs. Grafana uses `acme_reader`.

Native history inserts prune readings older than seven days in batches. This does not prune event rows or the SQLite journal. For an occurrence with a valid close, a delayed open cannot reopen it. Check `ops_downtime` and `ops_incidents` for the selected run and interval rather than taking the last insert.

The first request on the first flow step anchors `ops_runs`, including a stopped source. Edge events use start time, not a run ID. Restart gaps and older delayed requests can misassign events. Avoid attributing ambiguous periods. Interrupted work is not a shipment. A missing `business_cursor.receipts_through` or lag over 15 seconds at the selected shift cutoff suppresses period counts and OEE.

`ops_period` clips UTC intervals `[start, end)` to one run and the selected Detroit shifts. Planned time excludes physical breaks. Run time subtracts the union of unplanned stops. Availability is run time divided by planned time. Performance is `45 × (good packs + scrap) / run seconds`. Quality is good packs divided by terminal count. Period OEE multiplies these factors. Missing evidence or an invalid denominator can leave a factor unknown. Edge's rolling 60-minute OEE can include samples before the selection.

Energy sums valid nonnegative meter deltas within each window. Missing or changed `meter_epoch_ms`, resets, drive coverage changes and gaps of 45 seconds or more break the series. Missing drive readings mean partial coverage. Cost assumes USD 0.12/kWh and requires complete coverage. The [optional Redpanda check](../../../examples/miravo-litmus-edge-dfd/stream/README.md) compares downtime transitions with `downtime_events` after a consumer restart. It is separate from production and order release.

The v1 catalog joins by asset ID (`cnc-op10`), not display tag (`DET-L01-OP10`). Keep the UNS path, protocol, unit, run and clock with each observation. Use `observedAt` for plain MQTT and register samples. They have no source clock (`sourceAt: null`). `fixtures/edge-v1.json` captures startup samples across four protocols. Replay tests check recorded evidence, not current delivery. Compare fresh values and quality with independent wire reads. Only pump `elapsed_s` promises a one-second MQTT heartbeat. Without a schedule or an explicit failure, silence on another topic means unknown. Missing MQTT samples alone do not prove downtime.

## Credential Resolution

```mermaid
flowchart TD
    ENV_FLAG["--target <label>"]
    CLI_FLAGS["--le-hostname"]
    ENV_VARS["LITMUS_EDGE_HOSTNAME / LITMUS_EDGE_API_TOKEN"]
    DEFAULT_ENV["Default env (first in targets.json)"]
    FAIL["Error: missing credentials"]

    ENV_FLAG -->|label found| NAMED["Named target"]
    NAMED --> MERGE{"--le-hostname override?"}
    MERGE -->|"--le-hostname given"| PARTIAL["Partial merge: flag hostname + target token"]
    MERGE -->|"no overrides"| USE_NAMED["Use named env values"]
    ENV_FLAG -->|label not found| FAIL

    CLI_FLAGS -->|hostname present| ENV_VARS
    ENV_VARS -->|both present| USE_ENV["Use env var values"]
    ENV_VARS -->|incomplete| DEFAULT_ENV
    DEFAULT_ENV -->|exists| MERGE_DEFAULT["Merge: flag/env > default env"]
    DEFAULT_ENV -->|empty| FAIL
```

Priority: `--target` > `--le-hostname` + `LITMUS_EDGE_API_TOKEN` > `LITMUS_EDGE_HOSTNAME` + `LITMUS_EDGE_API_TOKEN` > first saved target in `~/.miravo/integrations/targets.json`. Tokens are never flag values: they come from the env var, a saved target, or `le target add|update --api-token-stdin` (hidden prompt on a TTY, `lib/secret-input.ts`). Label matching is case-insensitive; `--le-hostname` overrides the hostname of a named target.

## Resilience

- `ListInstances` failure at planning: warn and treat all instances as new.
- `ListStaticAttributes` failure at planning: assume the instance is managed.
- LE rejects `CreateStaticAttributes` with `InstanceID`. Miravo imports DT models with marker placeholder attributes, then writes instance markers through `TransactionalInstanceUpdate.updateStaticAttributes` after instance create/update. A failure is non-fatal but counted as a failed item (status partial/error).
- An existing DT model with matching bindings plans as `noop`. On a mismatch, check the original protocol and preview again. Duplicate DT model names block planning, to avoid ambiguous `ImportModel` reconciliation.
- Admin apply retries only transport-style failures (502/503/504, timeouts); partial execution failures do not replay the whole apply.
- Aliases: generated devices, instances, DT topics and the `{device}` parameter replace `-` with `_`. Markers and UNS paths keep the full asset ID. DT dynamic attributes subscribe to DeviceHub alias topics as JSON with a `value` JSONata transform so measurements publish as scalars.
- Markerless cleanup: resources without a `miravo` marker are never removed, and models are never inferred by name.
- Tag planning skips unmanaged devices skipped by `--if-unmanaged=skip`. `--scope` and `--if-unmanaged` are validated up front. With `--json`, progress goes to stderr and stdout carries only plan JSON.
- Supported LE versions: v4.0.10 and later, tested through 4.4.2 (`le target test` probes `GET /sysinfo/devinfo` and warns below the minimum).
- Bundled Detroit setup on 4.4.2 verifies the PostgreSQL provider UUID, MQTT string history (`value_str`) and fresh samples on all 14 SQL streams before publishing the target.

## Files

`commands/le/` (`apply.ts`, `cleanup.ts`, `export.ts`, `export-template.ts`, `target.ts`) and `lib/le/`: `le-client` (GraphQL, Basic Auth, TLS skip-verify, 30 s timeout), `le-devicehub`, `le-digital-twins`, `le-drivers`, `le-auth`, `le-targets`, `le-integration-operations`, `le-endpoint`, `le-markers`, `le-plan`, `le-apply`, `le-cleanup`, `le-static-planner`, `le-template-exporter`.
