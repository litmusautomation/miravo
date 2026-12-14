# MQTT Adapter Diagrams

## Startup Flow

```mermaid
flowchart TD
    START["MQTTAdapter.start"] --> PARSE["Zod safeParse config"]
    PARSE --> VALID{"Valid?"}
    VALID -->|No| PERR["Throw ProtocolAdapterError"]
    VALID -->|Yes| MODE{"Embedded?"}

    MODE -->|Yes| BROKER["Start EmbeddedBroker on host:port"]
    MODE -->|No| EXTURL["Use external URL"]

    BROKER --> STOPPED1{"#stopped?"}
    EXTURL --> CONN["mqtt.js connect, reconnectPeriod: 0"]
    STOPPED1 -->|Yes| ROLLBACK
    STOPPED1 -->|No| EMBCOMMIT["Commit embedded direct-publish state"]

    CONN --> HANDLERS["Register event handlers"]
    HANDLERS --> WAIT["Wait for connection, 10s timeout"]
    WAIT --> STOPPED2{"#stopped?"}
    STOPPED2 -->|Yes| ROLLBACK["Rollback: clean client + broker"]
    STOPPED2 -->|No| COMMIT["Commit state"]

    WAIT -->|Timeout/Error| ROLLBACK
    ROLLBACK --> THROW["Throw ProtocolAdapterError, emit mqtt:start"]
```

## onTick Publish Flow (Delta-Driven)

```mermaid
flowchart TD
    TICK["onTick(graph: AssetGraphSnapshot)"] --> STORE["Store graph as pending + update latestGraph"]
    STORE --> BUSQ{"Has full bus? (delta-driven)"}

    BUSQ -->|No| PROJECTION["Full UNSProjection.project(graph)\n→ populate pendingPublishes (no-bus mode)"]
    BUSQ -->|Yes| COLD{"Cold start seeded?"}
    COLD -->|No| SEED["Full projection → seed pendingPublishes\nSet coldStartSeeded = true"]
    COLD -->|Yes| NOPOP["Skip: delta events populate\npendingPublishes via bus handler"]

    PROJECTION --> ACTIVE
    SEED --> ACTIVE
    NOPOP --> ACTIVE

    ACTIVE{"Drain already running?"} -->|Yes| RETURN["Return current drain promise"]
    ACTIVE -->|No| DRAIN["Drain pendingPublishes with cursor rotation"]

    DRAIN --> MODE{"Embedded or external?"}
    MODE -->|Embedded| BREADY{"Broker ready?"}
    BREADY -->|No| DSKIP["Track disconnected skip, emit mqtt:disconnected\nLeave pending topics queued"]
    BREADY -->|Yes| ELOOP["Publish batches directly to Aedes\n(capped at drain_budget, default 16384)"]

    MODE -->|External| CGUARD{"Client connected?"}
    CGUARD -->|No| DSKIP
    CGUARD -->|Yes| BP{"Backpressure at tick start?"}
    BP -->|Yes| BPSKIP["Skip tick, advance cursor, emit mqtt:backpressure\nLeave pending topics queued"]
    BP -->|No| XLOOP["Publish mqtt.js batches from cursor"]

    ELOOP --> RBE{"RBE enabled?"}
    XLOOP --> RBE
    RBE -->|Yes| CHANGED{"Value changed beyond deadband?"}
    CHANGED -->|No| FILT["Skip publish, messagesFiltered++"]
    CHANGED -->|Yes| PUB
    RBE -->|No| PUB["Serialize payload and publish QoS 0"]

    PUB --> ACK{"Publish callback ok?"}
    ACK -->|Yes| MPUB["messagesPublished++"]
    ACK -->|No| MERR["errorsCount++, emit mqtt:publish"]

    MPUB --> BATCH{"Batch limit reached?"}
    FILT --> BATCH
    MERR --> BATCH
    BATCH -->|No| NEXT["Continue current snapshot"]
    BATCH -->|Yes| YIELD["Await batch with shared timeout,\nyield to event loop"]
    YIELD --> MIDBP{"External backpressure after yield?"}
    MIDBP -->|Yes| MIDSKIP["Defer remainder, emit mqtt:backpressure\nKeep remainder queued"]
    MIDBP -->|No| NEXT

    NEXT --> DONECHK{"More pending graphs?"}
    BPSKIP --> DONECHK
    MIDSKIP --> DONECHK
    DSKIP --> DONECHK
    DONECHK -->|Yes| DRAIN
    DONECHK -->|No| DONE["Record lastPublishMs and exit drain"]
```

## Delta Bus Subscription

```mermaid
flowchart TD
    BUS["Event Bus: tick:complete { graph, delta }"] --> HANDLER["#handleTickComplete(graph, delta)"]
    HANDLER --> LOOP["For each MemberChanged in delta.memberChanged"]
    LOOP --> UPSERT["#upsertFromDelta(graph, mc)"]
    UPSERT --> RESOLVE["Map mc.assetId + mc.memberName → MQTT topic"]
    RESOLVE --> WRITE["pendingPublishes.set(topic, UNSValue)"]

    BUSRM["Event Bus: asset:removed"] --> RM["#handleAssetRemoved"]
    RM --> CLEAN["Delete instanceTopics + pendingPublishes for asset"]
```

## Shutdown Flow

```mermaid
flowchart TD
    STOP["MQTTAdapter.stop"] --> FLAG["Set #stopped = true"]
    FLAG --> TIMER["Cancel reconnect timer"]
    TIMER --> NULLREFS["Null all refs for concurrent safety"]
    NULLREFS --> UNREG["Unregister client handlers"]
    UNREG --> END["client.end with 5s timeout"]
    END --> BSTOP["EmbeddedBroker.stop"]
    BSTOP --> SCLOSE["Close TCP server first"]
    SCLOSE --> BCLOSE["Close aedes broker, 5s timeout"]
```

## Auto-Reconnect

```mermaid
flowchart TD
    CLOSE["Client close event"] --> CHK{"#stopped?"}
    CHK -->|Yes| NOOP["No-op"]
    CHK -->|No| RCFG{"Reconnect configured?"}
    RCFG -->|No| PERM["Permanent disconnect"]
    RCFG -->|Yes| SCHED["Schedule reconnect"]
    SCHED --> ATT{"Attempts remaining?"}
    ATT -->|No| EXHAUST["Emit mqtt:reconnect-exhausted"]
    ATT -->|Yes| DELAY["Wait: initialDelay * 2^n capped at maxDelay"]
    DELAY --> DOREC["Create new mqtt.js connection"]
    DOREC --> WAIT["Wait for connection"]
    WAIT --> STOPPED{"#stopped during await?"}
    STOPPED -->|Yes| CLEANUP["Clean up new client"]
    STOPPED -->|No| COMMIT["Detach old client, commit new, reset attempts"]
    COMMIT -->|retain enabled| CLEAR["Discard pending snapshot, queue and RBE cache"]
    CLEAR --> SEED["Next tick: project current graph including static tags"]
```

## Broker Modes

```mermaid
flowchart LR
    CFG["MQTT Config"] --> EMB{"embedded: true?"}
    EMB -->|Yes| PORT{"port"}
    PORT -->|1883| FIXED["aedes on configured host:1883"]
    PORT -->|0| EPHEM["aedes on OS-assigned ephemeral port"]
    FIXED --> DIRECT["Adapter publishes directly into Aedes"]
    EPHEM --> DIRECT
    EMB -->|No| EXT{"external URL set?"}
    EXT -->|Yes| AUTH{"Credentials?"}
    AUTH -->|Yes| EXTAUTH["mqtt.js client connects with username/password"]
    AUTH -->|No| EXTPLAIN["mqtt.js client connects without auth"]
    EXT -->|No| ERR["Error: provide URL or set embedded"]
```

## Control Transport

```mermaid
flowchart LR
    CP["Control Plane"] --> TRANSPORT["MQTTControlTransport"]
    TRANSPORT --> ADAPTER["MQTTAdapter publish-only control surface"]

    ADAPTER --> MODE{"Embedded or external?"}
    MODE -->|Embedded| EBROKER["EmbeddedBroker.publish"]
    MODE -->|External| ECLIENT["mqtt.js publish"]

    EBROKER --> TOPICS["$miravo/* topics"]
    ECLIENT --> TOPICS
```
