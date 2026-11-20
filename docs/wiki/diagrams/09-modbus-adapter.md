# Modbus TCP Adapter Diagrams

## Addressing contract

`packages/protocols/modbus/src/register-allocator.ts` exports the pure `allocateRegisterBlocks` function shared by the adapter and LE static planner. Asset order is graph insertion order (template declaration/spawn order); members follow compiled model declaration order. String members are skipped. Each asset gets its required registers rounded up to a multiple of 16, starting at the previous block's end; String-only assets need no registers.

Allocation state lasts until adapter restart/reset. Existing blocks keep their bases, removal leaves zero-filled gaps, and new or re-added assets append after the high-water mark. Gaps are not reused, even after an empty graph. Member changes remain inside the reserved block; overflow is truncated, never allowed to overlap another asset. Fresh runs of the same template/models yield the same layout. The 65,536-register cap retains the actionable warning to reduce assets or use MQTT/OPC UA.

The manifest joins allocator addresses by asset/member. `miravo adapter inspect modbus [--json]` and the Console consume this map; no new endpoint is required. Offline LE allocation runs before asset filters; live planning uses manifest addresses after runtime changes.

## Architecture Overview

```mermaid
flowchart LR
    A["CLI --modbus flag"] --> B["ModbusAdapterConfigSchema"]
    B --> C["Validated Modbus config"]
    C --> D["new ModbusAdapter(engine.bus, engine)"]
    D --> E["ModbusAdapter.start()"]
    E --> F["EmbeddedModbusTCPServer"]
    F --> G["net.Server + MBAP framing"]
    G --> H["128KB pre-allocated Buffer\n(65536 registers x 2 bytes)"]

    TICK["Engine tick loop"] --> I["ModbusAdapter.onTick(graph)"]
    I --> J["Snapshot coalescing"]
    J --> K["processGraph: rebuild register map if needed"]
    K --> L["Write all member values to buffer"]

    CLIENT["Modbus TCP Client"] --> READ["FC 03 Read Holding Registers"]
    READ --> H
    CLIENT --> WRITE["FC 06/16 Write Single/Multiple Registers"]
    WRITE --> PW["Request handler validates complete member writes"]
    PW --> RML["Reverse map lookup"]
    RML --> ENGINE["engine runtime.setMembersAtomic()"]

    subgraph "Register Map"
        RM["BuildRegisterMap"] --> ORDER["Assets in first-seen order"]
        ORDER --> MEMBERS["Members in declaration order"]
        MEMBERS --> ALLOC["Shared allocator: fixed blocks rounded to 16"]
        STATE["Active blocks + high-water mark"] --> ALLOC
        LE["LE static planner"] --> ALLOC
    end

    subgraph "Type Mapper"
        TM["typeMapper"] --> F32["Float32 → 2 registers"]
        TM --> I32["Int32 → 2 registers"]
        TM --> U16["UInt16 → 1 register"]
        TM --> BOOL["Boolean → 1 register"]
        TM --> STR["String → skipped"]
    end
```

## Adapter Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Stopped
    Stopped --> Starting: start(config)
    Starting --> Running: net.Server listening + bus subscriptions ready
    Starting --> Stopped: error (cleanup server + bus)
    Running --> Stopping: stop()
    Stopping --> Stopped: close server, detach bus handlers, clear state
    Running --> Running: start() rejected (already running)
    Running --> Running: onTick(graph) → coalesce snapshot → write buffer
    Stopped --> Stopped: stop() no-op (idempotent)
    Stopped --> Stopped: onTick() no-op
```

## onTick Flow

```mermaid
flowchart TD
    TICK["onTick(graph: AssetGraphSnapshot)"] --> GUARD{"Adapter running?"}
    GUARD -->|"no"| NOOP["Return (no-op)"]
    GUARD -->|"yes"| COALESCE["Coalesce snapshot values"]
    COALESCE --> DIRTY{"Register map dirty?\n(new/removed assets)"}
    DIRTY -->|"yes"| REBUILD["Update map using retained blocks\nclear gaps, append new blocks"]
    DIRTY -->|"no"| WRITE["Write values to buffer"]
    REBUILD --> WRITE
    WRITE --> LOOP["For each mapped entry"]
    LOOP --> TYPE{"Entry data type?"}
    TYPE -->|"Float32"| WF["writeFloatBE at offset (2 regs)"]
    TYPE -->|"Int32"| WI["writeInt32BE at offset (2 regs)"]
    TYPE -->|"UInt16"| WU["writeUInt16BE at offset (1 reg)"]
    TYPE -->|"Boolean"| WB["writeUInt16BE 0/1 at offset (1 reg)"]
    TYPE -->|"String"| SKIP["Skip (not mappable)"]
    WF --> NEXT["Next entry"]
    WI --> NEXT
    WU --> NEXT
    WB --> NEXT
    SKIP --> NEXT
    NEXT --> LOOP
```

## Write-Back Path (Client Writes)

FC06 cannot cover a 32-bit member and returns exception 02 for that target. Validation runs before the server copies request bytes into the register image. Atomic batches are per asset.

```mermaid
flowchart TD
    CLIENT["Modbus TCP Client"] --> FC{"Function code?"}
    FC -->|FC06| SINGLE["Validate fixed-length single-register request"]
    FC -->|FC16| MULTI["Validate quantity, byte count and request length"]
    SINGLE --> POLICY["Adapter receives address and value bytes"]
    MULTI --> POLICY
    MULTI -->|Invalid request| VALUE["Exception 03: Illegal Data Value"]
    SINGLE -->|Invalid request| VALUE
    POLICY --> COVERAGE{"Every target mapped, writable and fully covered?"}
    COVERAGE -->|No| ADDRESS["Exception 02: Illegal Data Address"]
    COVERAGE -->|Yes| DECODE["Decode complete members; group writes per asset"]
    DECODE --> SET["runtime.setMembersAtomic per asset: validate and apply"]
    SET --> RESULT{"Accepted?"}
    RESULT -->|Type or range rejection| VALUE
    RESULT -->|Other rejection| ADDRESS
    RESULT -->|Yes| COPY["Copy request values to register buffer"]
    COPY --> ACK["Return normal write response"]
```

## Register Map Layout

```mermaid
flowchart TD
    subgraph "Deterministic Allocation"
        GRAPH["AssetGraphSnapshot"] --> SORT_I["Assets in template declaration order"]
        SORT_I --> INST1["Asset: compressor-001"]
        SORT_I --> INST2["Asset: pump-001"]
        SORT_I --> INST3["Asset: pump-002"]

        INST1 --> SORT_S1["Members in model declaration order"]
        INST2 --> SORT_S2["Members in model declaration order"]
        INST3 --> SORT_S3["Members in model declaration order"]

        SORT_S1 --> R1["pressure (Float32) → regs 0-1"]
        SORT_S1 --> R2["temperature (Float32) → regs 2-3"]
        SORT_S2 --> R3["flow_rate (Float32) → regs 16-17"]
        SORT_S2 --> R4["rpm (Float32) → regs 18-19"]
        SORT_S3 --> R5["flow_rate (Float32) → regs 32-33"]
        SORT_S3 --> R6["rpm (Float32) → regs 34-35"]
    end
```

## CLI Integration Flow

```mermaid
flowchart TD
    START["miravo start"] --> OPTS["Parse CLI options"]
    OPTS --> CHECK_FLAG{"--modbus flag set?"}
    CHECK_FLAG -->|"no"| SKIP_MB["Skip Modbus"]
    CHECK_FLAG -->|"yes"| CREATE_A["new ModbusAdapter(engine.bus, engine)"]
    CREATE_A --> BUILD_CFG["Build config (port, host)\nDefault port: 1502"]
    BUILD_CFG --> ADAPTER_START["adapter.start(config)"]
    ADAPTER_START --> REGISTER_A["engine.registerAdapter(adapter)"]
    REGISTER_A --> BANNER["Add endpoint to startup banner"]

    ADAPTER_START -->|"EADDRINUSE"| ERR_A["ProtocolAdapterError: suggest --modbus-port"]
    ADAPTER_START -->|"EACCES/EPERM on port < 1024"| ERR_B["ProtocolAdapterError: privileged port — suggest ≥1024, .miravo.yaml, or explicit 502 bind"]

    SKIP_MB --> WARN_CHECK{"--modbus-port or --modbus-host set?"}
    WARN_CHECK -->|"yes"| WARN["Log warning: flag ignored without --modbus"]
    WARN_CHECK -->|"no"| DONE["Continue without Modbus"]
```

## Register Map Introspection

```mermaid
flowchart LR
    CLI["miravo adapter inspect modbus"] --> CLIENT["admin-client.ts\nGET /api/manifest"]
    CLIENT --> ADMIN["admin-server.ts\n/api/manifest"]
    ADMIN --> ENGINE["engine.getManifest()"]
    ENGINE --> BUILD["buildManifest(): joins graph + all introspect()"]
    BUILD --> RESP["{ tags: [...], summary, protocols }"]

    CONSOLE["Console UI\nTag Explorer"] --> FETCH["fetch('/api/manifest')"]
    FETCH --> ADMIN
```

## Server Internals

```mermaid
flowchart TD
    subgraph "EmbeddedModbusTCPServer"
        NET["net.Server"] --> CONN["Client connection"]
        CONN --> MBAP["MBAP frame decoder"]
        MBAP --> UNIT["Unit ID: any, echoed"]
        UNIT --> BUF["Holding registers buffer\n128KB (65536 x 2 bytes)"]

        BUF --> FC03["FC 03 / FC 04: Read\n→ exception 02 outside allocated map, 03 on bad quantity"]
        BUF --> FC06["FC 06: Write Single Register\n→ adapter validates, engine applies, then buffer"]
        BUF --> FC16["FC 16: Write Multiple Registers\n→ adapter validates, engine applies, then buffer"]
        BUF --> FCX["Any other FC\n→ exception 01"]
    end
```
