# Verify Detroit downtime delivery with Redpanda

This optional simulation check compares a stopped and resumed consumer with a fresh replay and the original PostgreSQL transitions. Neither orders nor dashboards read Kafka. Leave the overlay and connector off for normal operation.

## Start an empty broker

Use the example directory and the same shell, Compose project and launch files as the running plant. Check that the SQL connector is delivering current downtime events. This check needs a fresh stream volume, not a fresh plant. Confirm the database and Edge clocks agree at 1× speed.

1. Keep the passwords outside the checkout. The private directory protects the file on the host. The container needs read access under its own user. Retain this directory for the life of the stream volume. Never print the passwords or include them in evidence.

   ```sh
   umask 077
   private=$(mktemp -d)
   export STREAM_KEYS="$private/keys" STREAM_EVIDENCE="$private/capture"
   (openssl rand -hex 32 && openssl rand -hex 32) >"$STREAM_KEYS"
   chmod 0444 "$STREAM_KEYS"
   base_files=${COMPOSE_FILE:-docker-compose.yml}
   export COMPOSE_FILE="$base_files:compose-stream.yml"
   ```

2. **Assigned appliance only:** verify `DETROIT_HOST` is the approved lab IPv4 interface from the appliance launch. Restrict TCP 19092 to that appliance. SCRAM authenticates the connection but does not encrypt events. Never publish the port on an untrusted network. Add the port mapping:

   ```sh
   export COMPOSE_FILE="$COMPOSE_FILE:stream/publish.yml"
   ```

   Bundled Edge uses `det01-stream:9092` on `operations`. Skip the port mapping. Neither mode publishes an admin port.

3. Start only Redpanda. Initialize the topic and user on the new volume. If setup stops before delivery begins, rerun `init` with the same keys and empty topic. Stop on a conflict. After delivery begins, reuse the same password file and skip `init` on restart. The single partition retains up to one day or 128 MiB, subject to segment cleanup.

   ```sh
   stream() { docker compose --profile streaming "$@"; }
   stream config --quiet
   stream up -d --wait --wait-timeout 150 --no-deps redpanda
   stream exec -T redpanda sh /stream/broker.sh init
   stream exec -T redpanda sh /stream/broker.sh rpk security acl list
   ```

   Confirm `detroitEdge` has only `WRITE` and `DESCRIBE` on `det01.incidents.v1`. Keep the admin account inside the broker. The local audit uses `rpk` there, not the Edge account.

## Attach the native Edge producer

Use the Litmus Agent Toolkit. Do not import a modified plant template. Run `litmus profile test "$EDGE_PROFILE"` and confirm the target belongs to this project. Use `--profile "$EDGE_PROFILE"` for every target operation in either launch mode.

1. Use `litmus find "integration connector"` and `litmus edge integration connector create --context`. Inspect the target, providers, connectors and mappings. Confirm the native experimental **Kafka** provider and its ID on this target. Stop if the name is taken or the provider is unavailable. A provider listing alone does not verify delivery.
2. Under `litmus edge integration`, preview `connector create` with `--dry-run`, review it privately, then apply it as `det01-incident-stream`. Keep the connector disabled until the baseline below. Supply the provider ID and these `--config` fields through protected toolkit input. Use the second line of `STREAM_KEYS` for the password. Do not paste credentials in commands, logs or exports. Treat previews as sensitive.

   ```json
   {
     "brokers": "det01-stream:9092",
     "topic": "det01.incidents.v1",
     "username": "detroitEdge",
     "password": "<private Edge password>",
     "saslMechanism": "SCRAM-SHA-256",
     "connectionType": "tcp",
     "workersCount": 1,
     "clientId": "det01-edge",
     "queueMode": "fifo",
     "requiredAcks": "all"
   }
   ```

   For the appliance replace `brokers` with the literal lab address and port from `stream port redpanda 19092`. Do not use a Compose alias there.
3. Preview and apply `topic create det01-incident-stream --local-name acme.detroit.events.downtime --remote-name det01.incidents.v1 --direction outbound`. Verify the mapping. Preview `connector enable det01-incident-stream`. Keep both PostgreSQL event routes active.

## Stop, resume and reconcile

1. Run `sh stream/evidence.sh begin` immediately before applying the reviewed enable action. It checks the empty partition, records the database clock and identifies the run in `ops_runs`. An unmatched SQL event during enablement fails the check. Verify the connector state through the toolkit.
2. After two new downtime transitions, run `sh stream/evidence.sh pause`. Group `det01-audit` reads two records and exits. The script verifies committed offset 2 and saves the partition end offset (`stopped`). Existing backlog does not count as new delivery.
3. Let more transitions arrive, then run `time sh stream/evidence.sh verify`. If the partition has not grown, wait and retry. Once it grows, the script closes the UTC window and waits 35 seconds for delayed events (including the 30-second idle threshold). It resumes the group to a fixed offset, verifies the commit and replays from offset zero. Other deliveries can continue.
4. Keep the result, elapsed time, project, run ID, commit and image digest with the qualification report. Keep the raw capture private. `paused` and `committed/finished` record the group offsets.

The replay must match the full consumer prefix by offset and value. SQL reconciliation covers `[from, to)` in UTC epoch milliseconds, using `started_ms` for opens and `ended_ms` for closes. At least three transitions must match, including one delivered during the pause. The capture window and all replayed events, including each event’s start, must belong to the reported `runId`. Start a fresh capture if the run changes or cannot be identified. The check compares IDs, status, times, site, area, line, station, category, reason and nullable duration in both directions. An open end of zero equals null. SQL row order does not matter. Duplicate IDs with the same status fail even if one copy falls outside the window.

Each consumer has 60 seconds inside the broker, with five seconds to exit. Each Compose read times out after 75 seconds. The prefix limit is 10,000 records. If SQL lags or replay fails, rerun `verify` for up to three checks total. Each reads the same committed prefix and event window. A pass covers only those observations, not later arrivals. If a group read or commit check fails, inspect the gap and repeat with a fresh stream volume. Never reuse partial output or reset SQL.

## Detach without stopping the plant

Repeat `litmus profile test "$EDGE_PROFILE"` and verify project ownership again. Preview, apply and verify `connector disable det01-incident-stream`, then do the same for `connector delete det01-incident-stream`. Confirm the SQL routes still deliver. Remove only the broker container:

```sh
stream stop redpanda
stream rm -f redpanda
export COMPOSE_FILE="$base_files"
```

The project volume and keys remain available for restart. For permanent removal, inspect the exact volume's Compose project and volume labels. Remove only the detached `stream-data` volume for this project, then delete its private keys once the capture has been handled. Never run `down -v` to detach streaming.
