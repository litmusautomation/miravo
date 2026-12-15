# Litmus Edge

## Choose the route

| Goal | Action | What it establishes |
|---|---|---|
| Prepare files without access to Edge | Export a template and CSV | Planned device and tag mappings |
| Connect a plant to an existing Edge | Preview and apply with an authorized Miravo target | Managed devices, models and twin instances in the selected scope |
| Observe an existing integration | Use [destination checks](#verify-at-the-destination) | What the chosen Edge or client actually receives |
| Run a complete local example | [Detroit Compose demo](#acmeprecision-detroit-demo-docker-compose) | A separate plant, preconfigured analytics, event store and dashboards |

Applying a plant does not install the Detroit dashboards or analytics. Keep the user's chosen target. Verify `miravo le <command> --help` on the installed version. [Miravo integration guide](https://miravo.litmus.io/docs/integrations/litmus-edge)

**Check both directions.** Miravo needs API access to manage Edge. Edge needs a route back to each controller or MQTT broker. Test the data path separately from API sign-in. Use a source hostname resolvable from Edge and actual reachable ports. Container aliases are local to their network. `localhost` on an appliance points to the appliance itself.

Keep the admin API local. An export or a named target alone does not authorize changing network exposure. For an authorized remote connection, check current binds and restrict changes to the necessary interface and adapters. Reconfiguring a listener interrupts its clients. Preserve the old settings, use the installed adapter help, check the new route and restore on failure. Never change a shared listener for a local probe.

## Path A: export, import in the Litmus Edge UI (no direct access needed)

```bash
miravo le export template -t <template> --source-hostname <reachable-host> \
  --exposed-port modbus=5502 -o ./out/plant --json
```

The port is an example. Omit the override when the template port is correct. Repeat `--exposed-port <protocol>=<port>` for each remapped listener. This changes the exported address, not what Miravo binds. Check the returned file paths and protocol counts against the requested scope.

Without `--protocol`, each asset gets one planned protocol, preferring OPC UA when several apply. A combined export does not duplicate every device across every adapter. Use `--protocol <name>` for one route and account for skipped assets. For an existing S7 allocation, verify the running ledger before relying on an offline map.

Import the JSON only when requested. Imported devices start stopped. Start the intended devices when authorized and verify them. For an existing device use the CSV to add tags. Export alone does not require a connected Edge.

From a running factory: `miravo le export tags --device <name> --protocol <opcua|modbus|mqtt|s7> [--asset <id>] [-o tags.csv]` writes the tag CSV (it finds the factory of this `MIRAVO_HOME` itself; add `--admin-url` only for another one). `--device` is only a label written into the CSV `deviceName` column, not a filter: use `--asset` to narrow. `miravo le export dt <model>` writes a Digital Twins model JSON.

## Path B: apply directly

Implicit scope follows the selected protocol. OPC UA can expose `speed` and string `status` where Modbus exposes only `speed`. Before the first mixed import, declare `protocol_scope` per asset. Shared twins bind only common tags across declared routes, filtered siblings and spares. Review omissions without dropping route-specific device tags. `--scope` selects resource types. CLI and Console need read access to the model's dynamic attributes. Matching bindings are reusable, including older models. If they differ, stop and preview with the original protocol. Do not delete or migrate the model to force a match.

1. Check `miravo le target list --json` for the requested target. Use `miravo le target inspect <label>` to confirm the Edge and source. Miravo targets and Litmus Agent Toolkit profiles are separate. Do not infer a target from a matching label or copy credentials between tools.
2. If a target is missing, have the user supply the key privately to Miravo. Never ask for or reuse a key pasted in chat. For example, in a private Bash terminal:

   ```bash
   (read -rs -p 'Edge API key: ' LE_TOKEN && printf %s "$LE_TOKEN" | miravo le target add --label demo --hostname <le-host> --source-hostname <reachable-host> --api-token-stdin)
   ```

   Confirm with `miravo le target test demo`. A source hostname like `'{asset}.plant.internal'` gives each asset its own controller host. The MQTT devices use `mqtt.plant.internal`. Each name must resolve to the correct endpoint. Asset IDs must then be valid hostname labels.
3. Preview the scope. Review creations, updates, skipped resources, blockers and ownership. Apply only the requested plan with identical target, scope and exposed ports. A preview request ends at the preview.

   ```bash
   miravo le apply --target demo -t <template> --dry-run
   miravo le apply --target demo -t <template> --yes
   ```

   Devices created by apply start immediately. A rerun should converge. Inspect unexpected changes before retrying. Use `--area`, `--line`, `--asset` or `--scope` for a subset. Check the destination below.
4. **Cleanup only on request.** Preview `miravo le cleanup --target demo -t <template> --dry-run`. Check owner, template and counts. Confirm the same scope with `--yes` in place of `--dry-run` only when authorized. Never broaden to all instances or all managed resources to resolve a conflict. Cleanup leaves the local template intact.

**Console alternative.** On the factory’s Integrations tab, choose the intended target and running template or asset. Review the dry run before confirming Apply, Re-apply or Clean up. The Applied label reflects device ownership. Check live values separately. For an ownership conflict, identify the owning instance and leave it intact until the user specifies which installation to manage.

## Verify at the destination

If the Litmus Agent Toolkit is available, follow its skill and policy. Use the intended profile explicitly and verify it points at the same Edge as the selected Miravo target. For example, check the installed help and use these read-only commands:

```bash
litmus profile list
litmus profile test <profile>
litmus edge devicehub device status --profile <profile>
litmus edge devicehub tag list --profile <profile> --device <device> --all
litmus edge datahub tag watch <device> --profile <profile> --tag <tag> --max-events 2 --timeout-ms 15000
```

1. Match the device and tag in the destination to the actual address from `miravo adapter inspect <protocol> --json`. Client counts on Miravo can include your own probe or another application.
2. API sign-in, Edge broker access and device connection are independent checks. A DeviceHub live watch needs a direct Edge profile and live-data access. Edge's NATS proxy is distinct from the plant's MQTT broker. Do not change access to complete a read.
3. Watch before a natural transition or an authorized simulated fault. Match the value, unit, quality when available and time window. A quiet change-only tag can be healthy. An empty watch is inconclusive. Check stored history if available, identifying the period separately.
4. For an analytics or dashboard request, also trace a computed value or event to its final panel or store. Verify a closed incident after recovery. Without toolkit access, use an authorized destination UI or report exactly which hop remains unverified. Never work around a denied read.

## AcmePrecision Detroit demo (Docker Compose)

For a guided demo, use the signed-in Detroit floor at 1× with the serial journal and `MIRAVO_DETROIT_PRESENTER=true`. Confirm live deliveries before starting a session. Keep the initiating login open and stay at 1×. Only the operator can approve a simulated repair. Report recovery only after a fresh qualifying pack and independent Edge confirmation. Use the [five-minute walkthrough](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd#present-the-line-in-five-minutes). Leave repair approval to the operator. Verify recovery independently in Edge history.

Use the [Detroit runbook](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd#start-a-fresh-project) for a separate simulated plant. Preserve the user's target. For an authorized development appliance follow the [appliance procedure](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd#connect-an-assigned-development-appliance) instead of bundled setup. Set `DETROIT_HOST` to the isolated lab interface on the Compose host. Run `bun scripts/appliance-template.ts --preflight` in the example directory before Compose publishes ports. Check all 16 PostgreSQL routes in the preview regardless of `LE_TSDB_URL`. For an older installation, follow the [database and Edge upgrade procedure](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd#upgrade-an-owned-database) before resuming writers. Remap the export offline. Never send first-boot setup to an existing site.

Both modes need Docker API 1.45+ on client and server, Compose with `volume.subpath`, and `jq`. Set a distinct `DETROIT_BUSINESS_PASSWORD` privately. With the chosen Compose files, require `./preflight.sh` to verify read-only journal isolation before launch.

1. For bundled Edge require a compatible licensed local Edge image (default `litmusedge-std-docker:4.4.2`, never pulled) and explicit authorization to accept terms. Stop without approval. Use the full checkout:
   ```bash
   git clone --depth 1 https://github.com/litmusautomation/miravo.git && cd miravo
   bun install --frozen-lockfile && cd examples/miravo-litmus-edge-dfd
   ```
2. Choose an unused `COMPOSE_PROJECT_NAME` with new volumes. Clear appliance overrides. Configure passwords privately per README. Only after approval set `LE_ACCEPT_EULA=Y`. Check `docker compose config --quiet`, run `./preflight.sh` and only then run `docker compose up -d --build`. Keep Miravo, setup and the export on the same revision. Do not reuse old S7 or Modbus maps.
3. Run `docker compose wait le-setup`, then check `docker compose ps -a`. On 4.4.2, use `value_str` for MQTT string history and verify **Litmus Edge Demo** in Miravo after successful setup. Allow up to ten minutes after `le-setup` starts. Grafana can open before setup or during a stock shortage. Require fresh PostgreSQL samples across all 14 history streams, setup exit 0 and a separate license check. On failure inspect redacted logs and the import receipt. Never repeat an uncertain upload. Miravo and setup do not restart automatically. Resolve links with `docker compose port` for `miravo 8080`, `litmus-edge 443` (HTTPS) and `grafana 3000`.
4. Check all eleven devices, six Analytics workspaces, two event connectors and fourteen history connectors. Verify fresh PostgreSQL data in all eight Grafana dashboards. Compare fresh OPC UA CNC vibration, S7 press oil temperature, Modbus compressor pressure and plain MQTT conveyor and pump values with Edge. Use asset IDs for joins (`cnc-op10`, display `DET-L01-OP10`). Keep units, quality and receipt times. Replay of the v1 fixture cannot verify a live run.
5. Compare `ops_requests` with `ops_orders` for reservation and acceptance. The first flow step requests stock even if stopped. A hold can defer acceptance after reservation. Miravo schedules the lot. The business simulator reserves stock and publishes the release. If the source waits, check `business` logs, inventory and the journal and release mounts. Never fabricate an approval. Reconcile consumed blanks against first-station receipts and shipped plus scrapped pieces against terminal records for that order. Report incomplete work separately. `ops_service` records proposals only.
6. Watch `/floor/acme-detroit` fill. `robot-pack.last_serial_history` shows only the latest good pack. To [trace the first pack](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd#trace-the-first-pack), select the earliest good packing completion by `sequence` for the target `runId` in the persisted SQLite journal. Use the observed station `run_id` and a consistent snapshot. Match history by `runId` and `serialId`. Without a snapshot, defer the trace. Never stop or restart the plant to read history. DET-A and DET-B alternate after 400 starts. For a recorded leak compare pressure in bar before robot and press symptoms, then check recovery. Loss of Mosquitto alone interrupts observations, not production. The local `standby-generator` powers essential loads before utilities. Production waits for stable grid power.
7. Pin one run, time range and Detroit shift in **Plant Overview**. Follow one serial in **Quality & Genealogy**. Compare **Line-1 OEE & Downtime** with period counts, not the rolling Edge series. Check **Edge Operations** for missing readings. After MQTT reconnect, require fresh observations beyond retained values. Leave gaps unknown.

For a [paired investigation](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd#export-read-only-evidence), use `--pair` once as `acme_reader`. Use the operations network for bundled PostgreSQL. Share only `observations.json` until findings are recorded. Exclude disputed restart intervals. Treat stale receipt coverage and meter changes as gaps, not zero output or consumption.

Keep Redpanda off by default. For an explicit [streaming check](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd/stream), compare native Kafka delivery with SQL before and after consumer restart. Report unverified delivery if you only saw the provider listed.

Only on an explicit shutdown request, confirm the project and use `docker compose down`. Preserve volumes unless the user explicitly requests deletion. This does not undo appliance imports.

## Tips

- MQTT tags on Litmus Edge are strings holding the whole Miravo JSON message, or the bare value text with `protocols.mqtt.payload: plain` (still `string` tags; the template's MQTT config) (the MQTT Client driver has no string-to-number or JSON field extraction). For numeric tag values, apply OPC UA, Modbus or S7.
- S7 tags are typed `DB` tags at the DB number and byte offset of the factory's durable ledger: apply S7 from the running factory, since offline `le export` assumes a fresh ledger. S7 omits flow-generated `last_serial_history`. Read it via MQTT or OPC UA where enabled.

- Use 1× for live comparisons. Check whether analytics uses source timestamps or receipt time before interpreting accelerated data.
- Fewer or more devices than expected after apply: the template changed between applies; `--dry-run` shows the plan.
- "Source hostname unreachable": Litmus Edge cannot dial back to Miravo. Fix `miravo le target update <label> --source-hostname <reachable-ip>` and check exposed ports and firewall.
- Auth error: re-check that the token is an API key; `target test` validates without applying.
- Do not read or edit Miravo state files directly; use `miravo le target ...` verbs. The audit log lists applies and cleanups: ask the user to share (and redact) entries rather than reading them.
