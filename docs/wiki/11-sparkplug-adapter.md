# Sparkplug B Edge Node

`packages/protocols/sparkplug` projects one running factory into one Sparkplug Edge Node and each asset into a Device. The released [Eclipse Sparkplug 3.0.0 specification](https://sparkplug.eclipse.org/specification/version/3.0/) owns the wire contract. The `mqtt` adapter remains custom JSON; neither adapter substitutes for the other.

## Runtime boundary

The CLI registers `SparkplugAdapter` with a graph snapshot reader, runtime member-write callback and engine error callback. Sparkplug reads every asset; the engine bypasses its other protocols’ `protocol_scope` filtering for this adapter. `protocols.sparkplug` and `--sparkplug-*` resolve identity/broker defaults. Sparkplug is opt-in and includes every asset when enabled. User configuration and CLI examples: [public guide](https://miravo.litmus.dev/docs/protocols/sparkplug).

Embedded mode starts a dedicated broker on loopback port 1884 and then connects a real MQTT client. External mode uses the configured MQTT/TLS/WebSocket endpoint. Both use MQTT 3.1.1 clean sessions and a protobuf NDEATH Last Will at QoS1, retain=false. Commands subscribe at QoS1; births/data/device deaths publish QoS0, retain=false.

Serialized session operations protect publication order and command handling. NBIRTH resets `seq=0`; DBIRTH and subsequent node/Device messages share a counter modulo256. NDEATH has no `seq` and contains only `bdSeq` as a metric. `bdSeq` starts at zero for a new Group ID / Edge Node ID pair and advances modulo256 before each MQTT CONNECT. Its reservation is committed durably in `$MIRAVO_HOME/protocol-state/sparkplug.sqlite` (default `~/.miravo/protocol-state/sparkplug.sqlite`), independently of factory snapshots and `--fresh`. SQLite serializes reservations across processes; unreadable or corrupt state prevents connection. Preserve this directory across deployments. Before restoring an older backup, stop every publisher using that identity and confirm the broker has ended those sessions and delivered or discarded pending Wills; rolling back the counter can otherwise reuse a live session’s value. A crash after reservation but before CONNECT can consume a value. Rebirth retains the current bdSeq, stops DATA, publishes NBIRTH and every DBIRTH, then resumes DATA. A publish failure destroys the session so fresh births repair lost ordering.

Device additions or metric schema changes publish a complete NBIRTH and all DBIRTH sequence before data; removals get DDEATH. Faults change values and quality rather than Device connectivity. Graceful stop publishes NDEATH before DISCONNECT; broken transport relies on the broker Will. Readiness requires a completed BIRTH sequence, not only a connected MQTT transport. Primary Host configuration gates births on matching online STATE with a non-stale timestamp. Current offline STATE sends NDEATH and reconnects; the host timestamp high-water mark survives reconnect. Multiple brokers and historical store-and-forward are unsupported.

## Metrics and writes

Console **Control → Monitor** configures the Sparkplug broker/port or external URL/credentials, Group ID, Edge Node ID and optional Primary Host ID. Applying settings to an enabled adapter stops the previous session through the normal NDEATH lifecycle, then opens a new MQTT session and publishes fresh births, subject to Primary Host gating. JSON MQTT has its own configuration. Credentials remain in server memory. Restoring a saved external connection requires its broker URL and any required credentials in startup configuration, including when the broker needs no authentication. See [admin API behavior](06-admin-http-server.md). Metrics distinguish MQTT transport (`brokerConnected`), host gating (`waitingPrimaryHost`) and publication (`publishing`) from readiness (`connected`); the Console shows these states separately.

Device names are runtime member names. All seven Miravo scalar types map to standard Sparkplug datatypes. The adapter does not use aliases, DataSets or Templates. The standard `Quality` Int32 property carries GOOD=192 or BAD=0; uncertain and bad runtime qualities both map to BAD because Sparkplug has no UNCERTAIN code. Quality-only changes produce DDATA. Node metrics are `bdSeq`, `Node Control/Rebirth` and `Devices/Count` (UInt32); additions update the count in NBIRTH, while removals update it through NDATA.

DCMD writes use the same runtime validation as other protocol writes: known asset/member, declared writable access, compatible scalar value and range. Malformed/unknown/readonly writes increment rejected writes; successful values return through the graph/DDATA. Required NCMD rebirth is independent of application member writes. No acknowledgement extension is introduced. Command authorization belongs to broker ACLs; embedded mode is unauthenticated.

Sparkplug uses current UTC wall time for payload publication and metric capture. Simulation speed does not alter Sparkplug clock rate. See [timestamp rules](07-protocol-adapter-timestamps.md) for the deliberate exception to other adapters' simulation-anchored timestamps.

## Acceptance boundary

Use the released official Edge Node TCK against its HiveMQ extension, with SessionEstablishmentTest, SendDataTest, ReceiveCommandTest, SessionTerminationTest and PrimaryHostTest. `Quality` uses the optional Properties group, so that group's assertions also require coverage through SendComplexDataTest. Unused aliases/DataSets/Templates remain outside the implemented profile; multiple-broker behavior is unsupported. Retain full assertion results: an overall PASS with INCOMPLETE does not establish full coverage.

Real-broker integration supplements TCK for runtime writes, dynamic assets, abrupt transport loss, reconnect/will matching, scalar bounds, sequence wrap and embedded operation. Local tests and decodable payloads alone do not establish compliance. No compatibility listing or logo use is implied.

See [data-flow diagram](diagrams/05-data-flow.md).
