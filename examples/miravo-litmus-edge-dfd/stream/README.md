# Verify Detroit downtime delivery with Redpanda

This optional simulation check compares a stopped and resumed consumer with a fresh replay and the original PostgreSQL transitions. Neither orders nor dashboards read Kafka. Leave the overlay and connector off for normal operation.

## Start an empty broker

Use the example directory and the same shell, Compose project and launch files as the running plant. Check that the SQL connector is delivering current downtime events. Use a quiet period with no pending deliveries. This check needs a fresh stream volume, not a fresh plant.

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

3. Start only Redpanda. Initialize the topic and user **once** on the new volume. On restart, reuse the same password file and skip `init`. The single partition retains up to one day or 128 MiB, subject to segment cleanup.

   ```sh
   stream() { docker compose --profile streaming "$@"; }
   stream config --quiet
   stream up -d --wait --wait-timeout 150 --no-deps redpanda
   stream exec -T redpanda sh /stream/broker.sh init
   stream exec -T redpanda sh /stream/broker.sh rpk security acl list
   ```

   Confirm `detroitEdge` has only `WRITE` and `DESCRIBE` on `det01.incidents.v1`. Keep the admin account inside the broker. The local audit uses `rpk` there, not the Edge account.

## Attach the native Edge producer

Use the Litmus Agent Toolkit. Do not import a modified plant template. Select `--profile appliance-441-vcenter-2` for the assigned appliance or the verified project-specific profile for bundled Edge on every operation.

1. Use `litmus find "integration connector"` and `litmus edge integration connector create --context`. Inspect the target, providers, connectors and mappings. Confirm the native experimental **Kafka** provider (observed ID `f0c40ed3-b354-4188-849a-6ceeb2f3b1c1`). Stop if the name is taken or the provider is unavailable. A provider listing alone does not verify delivery.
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

1. Run `sh stream/evidence.sh begin` immediately before applying the reviewed enable action. This records the empty partition and the last SQL row ID. Verify the connector state through the toolkit.
2. After at least two new downtime transitions, run `sh stream/evidence.sh pause`. Group `det01-audit` reads two records and exits. Check `paused` in `STREAM_EVIDENCE` for committed offset 2. Let additional transitions arrive while the consumer is stopped.
3. Wait for both connectors to drain during a quiet interval. Run `time sh stream/evidence.sh verify`. The consumer resumes from its commit. An independent read starts at offset zero. The check requires continuous identical offsets and values, then compares both directions against every new `downtime_events` row by event ID, status, start, end, station, category and reason. SQL insertion order may differ. Open ends of zero and null are equivalent.
4. Keep the counts, elapsed time, UTC window, project, run ID, commit and image digest with the qualification report. Check the final committed offset in `finished` against `replayed`. Keep the raw capture private. A pass covers this window only.

Each Compose read times out after 75 seconds. The capture accepts 3–10,000 records. For a mismatch, inspect both routes for lag, retries or transitions during setup. If only SQL is catching up, repeat `verify` before more events arrive. If a group read was interrupted, offsets expired or the window moved, report the gap and repeat with a fresh stream volume. Do not reset SQL or manufacture missing records.

## Detach without stopping the plant

Verify the target and ownership again. Preview, apply and verify `connector disable det01-incident-stream`, then do the same for `connector delete det01-incident-stream`. Confirm the SQL routes still deliver. Remove only the broker container:

```sh
stream stop redpanda
stream rm -f redpanda
export COMPOSE_FILE="$base_files"
```

The project volume and keys remain available for restart. For permanent removal, inspect the exact volume's Compose project and volume labels. Remove only the detached `stream-data` volume for this project, then delete its private keys once the capture has been handled. Never run `down -v` to detach streaming.
