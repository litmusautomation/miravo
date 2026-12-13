# Litmus Edge

[Litmus Edge](https://litmus.io/litmus-edge) is the industrial edge platform Miravo maps into: it ingests Miravo's OPC UA, Modbus TCP, MQTT and Siemens S7 data as if from a real plant, then adds Digital Twins, analytics and dashboards. Litmus Edge is the only shipped integration. Docs: `https://miravo.litmus.io/docs/integrations/litmus-edge`, `https://miravo.litmus.io/docs/cli/integrations/litmus-edge`. Everything lives under `miravo le`: verify flags with `miravo le --help`, `miravo le export --help`, `miravo le apply --help`, `miravo le target --help`. Supported: Litmus Edge 4.0.10 and later, tested through 4.4.2 (`target test` warns below 4.0.10). No Litmus Edge yet: run the [Detroit demo](#acmeprecision-detroit-demo-docker-compose) below, or give the user the free Developer Edition, `https://litmus.io/litmus-edge-developer-edition`, and continue once they have a host.

## Path A: export, import in the Litmus Edge UI (no direct access needed)

```bash
miravo le export template -t <template> --source-hostname <ip-LE-can-reach> \
  [--protocol opcua|modbus|mqtt|s7  (omit to export all assets in one file)] [--exposed-port <proto>=<port>] -o ./out/plant
```

Writes one Litmus Edge template JSON plus a tag CSV. Before importing into Litmus Edge, check these settings:

- **One combined file covers all protocols.** Without `--protocol`, the file set (`<prefix>.le-template.json` + `<prefix>-tags.csv`) holds every asset on its scoped protocol and the command prints the count per protocol (e.g. `opcua: 6, modbus: 2, mqtt: 2`): check it against the plant. `--protocol` narrows to one protocol (prefix becomes `<id>-<protocol>`), skips assets scoped elsewhere and warns with the skipped count and per-protocol commands. Omit it unless the user wants one protocol. The template planner includes injected plant-flow members supported by the protocol, not only the reusable model's members.
- **`--source-hostname`** defaults to `localhost`: pass an address Litmus Edge can reach (host IP; in Docker the Docker host IP, not `127.0.0.1`).
- **Ports must match.** `le export` has no port flags: it writes the template's ports. If you started Miravo with other port flags, or Docker or a firewall remaps them, pass `--exposed-port <protocol>=<port>` (repeatable) with the port Litmus Edge must dial.
- **Reachability.** When the user names a Litmus Edge host, verify `miravo adapter enable --help`, then reopen only its needed protocol listeners live on their current ports: `miravo adapter disable <protocol> && miravo adapter enable <protocol> -p <current-port> --host 0.0.0.0` (enable alone is rejected while the adapter runs; the factory keeps running). Confirm with `lsof -iTCP:<port> -sTCP:LISTEN` showing `*:<port>`; the enable message may still print 127.0.0.1. Preserve existing ports; keep admin on 127.0.0.1. No consent question or factory restart; report which listeners opened (OPC UA security is none; writable members accept remote writes). Check host firewall reachability; never expose admin.
- **Import.** In the Litmus Edge UI import the template JSON. Devices import stopped: start them, then tags show live values. Use the CSV to bulk-add tags to an existing device. Verify the running factory with `miravo probe` for managed loopback listeners and with an application client for external or authenticated targets ([verify.md](verify.md#probe-each-named-protocol-once)). Treat the application-integration check itself as separate: Litmus Edge reading is proven by live tags and client counts after import, not by `miravo probe` alone.

From a running factory: `miravo le export tags --device <name> --protocol <opcua|modbus|mqtt|s7> [--asset <id>] [-o tags.csv]` writes the tag CSV (it finds the factory of this `MIRAVO_HOME` itself; add `--admin-url` only for another one). `--device` is only a label written into the CSV `deviceName` column, not a filter: use `--asset` to narrow. `miravo le export dt <model>` writes a Digital Twins model JSON.

## Path B: apply directly

1. Never ask for a key in chat. Ask for the Litmus Edge host, then give the user one command to run in their own terminal, which reads the key without echoing it:
   ```bash
   read -rs LE_TOKEN && printf %s "$LE_TOKEN" | miravo le target add --label edge --hostname <le-host> --source-hostname <ip-LE-uses-to-reach-Miravo> --api-token-stdin
   ```
   Continue with the saved target once they say it ran. If they already pasted a key, use it once via `--api-token-stdin` to add or update a Miravo target, then use the saved target. Never pass the key as a command-line argument, write it to a file, echo it, or advise rotation.
2. Save a target (only Miravo persists its credential):
   ```bash
   printf %s "$LE_TOKEN" | miravo le target add --label demo --hostname <le-host> --source-hostname <ip-LE-uses-to-reach-Miravo> --api-token-stdin
   miravo le target test demo
   miravo le target list --json     # also: inspect, update (--api-token-stdin replaces the saved token), remove
   ```
   `--source-hostname` is how Litmus Edge reaches Miravo (Docker host IP or reachable address). `{asset}` in it gives each asset its own controller host (`'{asset}.plant.internal'`; MQTT devices use `mqtt.plant.internal`), and every name must resolve to Miravo (DNS or Docker network aliases). Asset ids must then be hostname labels: letters, digits and inner hyphens, at most 63 characters.
3. Preview, then apply (re-running reconciles without duplicates; unchanged devices, instances and parameter links plan as `NOOP`, so an unchanged re-apply writes nothing):
   ```bash
   miravo le apply --target demo -t <template> --dry-run
   miravo le apply --target demo -t <template> --yes
   ```
   Without `--protocol`, every asset is applied on its scoped protocol (`opcua` when it lists several). `--protocol X` limits the run to X and warns with the skipped count plus the `--protocol` runs for the rest.
   Devices created by `apply` start immediately (a file import creates them stopped). If Miravo runs on non-default ports, pass matching `--exposed-port <proto>=<port>` on `le apply` (and on `le export template`) so Litmus Edge dials the right ports.
   Prove Litmus Edge is reading: `miravo status` shows client counts per adapter (OPC UA sessions, Modbus and S7 clients and reads, MQTT clients). `0` means nothing is connected; `connected` alone only means the server is up.
   Options: `--scope devices,models,assets`, `--area`, `--line`, `--asset`, `--exposed-port <proto>=<port>`, `--if-unmanaged fail|skip`. `--le-hostname` plus env `LITMUS_EDGE_API_TOKEN` (env `LITMUS_EDGE_HOSTNAME`) replace a saved target.
4. Remove what Miravo created: `miravo le cleanup --target demo -t <template> --dry-run` (then without it, `--yes`), or `--all-managed`. `-t` removes what this Miravo instance applied for the template, offline or from the Console (both share the instance id of `MIRAVO_HOME`, packed into each resource's `miravo` marker). Add `--all-instances` to also remove what other Miravo instances (other machines or homes) applied for it. Resources without a `miravo` marker are never removed. The local template is untouched. Cleanup re-run converges to zero. `--scope models` without `assets` blocks (exit 1, listed under `Blockers`) while instances still use a model: remove instances first (add `assets` or omit `--scope`).

Console path: Factory page, Integrations tab, Litmus Edge. Each saved target (added on the Integrations page) has a card with one row per running template or standalone asset; a row reads Applied when the target holds devices with this instance's marker, even after an import or a terminal `le apply`, with Apply (Retry after a failure) and a menu with Re-apply and Clean up. A "No longer running" list offers Clean up for subjects still on the target. The dialog opens on a dry-run preview (counts such as `20 to create · 3 to update`, groups by action, skipped callout) and nothing runs until the confirm button. Only running templates and assets can be applied (a template applies just its live assets), and cleanup removes only what this Miravo instance applied for that template or asset; the dialog's Advanced section switches it to all Miravo instances. Apply blocks (naming the owner) when a same-named device or DT instance belongs to another Miravo instance or template; clean it up from that instance, or across all instances, first. Cleanup blocks, rather than deletes, anything whose ownership markers could not be read: retry once LE answers.

## AcmePrecision Detroit demo (Docker Compose)

A complete plant with Litmus Edge, Grafana and PostgreSQL, set up in one command: Miravo runs a six-station machining line with its utilities, and Litmus Edge reads it over OPC UA, Modbus TCP, MQTT and S7 and computes OEE, downtime and asset health. Run it when the user asks for the demo, or picks Litmus Edge without having one. It needs Docker Compose v2 and about 6 GB of free RAM.

1. Fetch the full source tree. Compose builds Miravo from the repository root to match the bundled Edge addresses:
   ```bash
   git clone --depth 1 https://github.com/litmusautomation/miravo.git && cd miravo/examples/miravo-litmus-edge-dfd
   ```
2. If host port 8080, 8443, 4222 or 3000 is taken, set `MIRAVO_PORT`, `LE_UI_PORT`, `LE_BROKER_PORT` or `GRAFANA_PORT` for that one in a `.env` file beside `docker-compose.yml`.
3. If the user supplies a Miravo image built from the same revision, set `MIRAVO_IMAGE` in `.env` to skip the Miravo build. Run `docker compose up -d`. Allow time for downloads and the build, then run `docker wait le-setup`. It prints `0` once Litmus Edge is configured (another 2 to 3 minutes on first start). Anything else: show the last lines of `docker compose logs le-setup` and stop.
4. Give the three links, all signed in as `admin` / `Miravo@Demo1`, and open Grafana in your browser if you have one:
   - Grafana: `http://localhost:<GRAFANA_PORT>`, opens on Plant Overview; KPIs fill in over the first minutes.
   - Litmus Edge: `https://localhost:<LE_UI_PORT>` (self-signed certificate).
   - Miravo: `http://localhost:<MIRAVO_PORT>`.

   Offer the demo's fault in **Try next**: shop air leaking (`docker exec miravo miravo inject compressor-001 valve_leak`), which drops the air header from about 8 to 3 bar: the robots misgrip, the press loses clamping and Line-1 stops, with each cause in Grafana's downtime log.

Litmus Edge runs on its two-hour trial; to use a license key, set `LITMUS_EDGE_LICENSE_KEY` in `.env` before step 3. Stop with `docker compose down`; add `-v` only when the user wants the demo's data deleted.

## Tips

- MQTT tags on Litmus Edge are strings holding the whole Miravo JSON message, or the bare value text with `protocols.mqtt.payload: plain` (still `string` tags; the template's MQTT config) (the MQTT Client driver has no string-to-number or JSON field extraction). For numeric tag values, apply OPC UA, Modbus or S7.
- S7 tags are typed `DB` tags at the DB number and byte offset of the factory's durable ledger: apply S7 from the running factory, since offline `le export` assumes a fresh ledger. Verified on Litmus Edge 4.4.0.

- If Miravo runs at `--speed N`, set Litmus Edge analytics time windows to match.
- Fewer or more devices than expected after apply: the template changed between applies; `--dry-run` shows the plan.
- "Source hostname unreachable": Litmus Edge cannot dial back to Miravo. Fix `miravo le target update <label> --source-hostname <reachable-ip>` and check exposed ports and firewall.
- Auth error: re-check that the token is an API key; `target test` validates without applying.
- Do not read or edit Miravo state files directly; use `miravo le target ...` verbs. The audit log lists applies and cleanups: ask the user to share (and redact) entries rather than reading them.
