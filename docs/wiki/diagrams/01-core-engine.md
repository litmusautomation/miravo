# Core Engine Diagrams

## Architecture

```mermaid
flowchart TD
    CFG["Config: .asset.yaml + .miravo.yaml"] --> CL["Config Loader + Model Compiler"]
    CL --> RT["Asset Runtime - register models, spawn AssetNodes"]
    RT --> SCH["Scheduler - bootstrap + tick loop"]
    RT --> PERSIST["State Persistence - validate/load/save structural snapshot"]
    RT --> BOOT["Asset bootstrap\n(asset:created -> reconcile clean live members;\nno faults, no observation artifacts)"]
    BOOT --> AG
    SCH --> PORTS["Input ports: snapshot of previous substep\n(single or summed sources, default if none readable)"]
    PORTS --> LC["Lifecycle Engine"]
    LC --> FE["Fault Engine"]
    FE --> EVAL["Passive seed + per-member pipeline\n(declaration order: generate/bind → lifecycle → fault → process map → observation → write)"]
    EVAL --> LINE["Line Runtime per substep: serial lines and opt-in plant flows → resolve events → commit"]
    RT --> INITIAL["Runtime station initialization: queue complete initial snapshot"]
    INITIAL --> DELTA
    LINE --> WMV["writeMemberValue - enforce actual value + detect changes"]
    WMV --> AG["AssetGraph - set member values"]
    WMV --> DELTA["AssetGraphDelta - MemberChanged records"]
    AG --> SNAP["AssetGraph Snapshot"]
    SNAP --> BUS["Event Bus: tick:complete { graph, delta }"]
    DELTA --> BUS
    BUS --> ADP["Protocol Adapters (consume delta for steady-state)"]
    BUS --> CP["Control Plane"]
    BUS --> PERSIST

    RNG["Seeded RNG: xoshiro128**"] --> RT
    PERSIST --> RT
    PERSIST --> ADP
```

## Engine State Machine

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> running : start\n(load/restore snapshot first if enabled)
    running --> paused : execute pause
    paused --> running : execute resume
    running --> stopped : stop
    paused --> stopped : stop
    stopped --> [*]

    note right of idle : createEngine returns here\nboot state may be preloaded before start()
    note right of stopped : No restart. Create new engine.
```

## Tick Execution Order

```mermaid
flowchart TD
    START["Tick: increment tick count; dt = interval × multiplier"] --> SPLIT["n = min(ceil(dt/max_step_s), max_substeps)"]
    SPLIT --> STEP["Advance simulation time by dt/n"]
    STEP --> ITER["For each AssetNode"]
    ITER --> QCHECK{"Quarantined?"}
    QCHECK -->|Yes| SKIP["Skip asset"]
    QCHECK -->|No| LC["1. advanceLifecycle: seconds-based ramp\nhours gated by previous running_member;\ninterval or stage service unless awaiting repair"]
    LC --> FE["2. evaluateFaults (prefer previousProcessValues;\nfall back to asset.members if missing from process map;\nprecursor phase: trigger fired, activation deferred, no event, no RNG)"]
    GRADUAL["triggerFault + gradual: true\nRequire declared precursor; repeated request preserves timer"] -.-> FE
    CANCEL["clearFault / ResetFault / maintenance\nCancel precursor without a fault event"] -.-> FE
    FE --> REPAIR["Active repair_after_s fault: count simulated intervals even while stopped<br/>When due, restore lifecycle and clear that fault only"]
    REPAIR --> HISTORY["Previous process history: initialized members if empty; otherwise prior substep\nStation initialization preserves the empty-history marker"]
    HISTORY --> SEED["3. Seed inTickMemberValues\n(passive vars, properties, writable overrides)"]
    SEED --> MEMBERS["4. For each member in declaration order"]
    MEMBERS --> SKIPCHECK{"Variable with generator or binding?"}
    SKIPCHECK -->|No| NEXT["Next member"]
    SKIPCHECK -->|Yes| OVERRIDE{"Writable override present?"}
    OVERRIDE -->|Yes| WRITE_O["writeMemberValue: override → node.members\n+ inTickMemberValues + delta if changed"]
    OVERRIDE -->|No| TYPECHECK{"Generator or Binding?"}
    TYPECHECK -->|Generator| GEN["generator.generate with context"]
    TYPECHECK -->|Binding| BEVAL["evaluateBoundMemberValue"]
    GEN --> LCEFF["5. applyLifecycleEffects"]
    LCEFF --> FEFF["6. applyFaultEffects (precursor ramp, onset/recovery ramps)"]
    FEFF --> FINITE{"isFinite?"}
    FINITE -->|No| ERR["Emit engine:error, skip member write"]
    FINITE -->|Yes| STORE["7. Store process value in inTickMemberValues"]
    STORE --> GATE_CHECK{"Gate\ndisabled?"}
    GATE_CHECK -->|Yes| SKIP_OBS["Skip observation → use process value as observed"]
    GATE_CHECK -->|No| OBS["8. Apply observation effects (noise→drift→outlier→gap→burst)\n(real ticks only; bootstrap skips this step)"]
    OBS --> QFOLD["9. Quality = worst-of observation (faults do NOT degrade quality)"]
    SKIP_OBS --> WRITE
    QFOLD --> WRITE["10. Clamp eu_range, writeMemberValue:\nobserved value + quality → node.members + delta"]
    BEVAL --> BWRITE["writeMemberValue + inTick maps\n(same value process + observed; no observation chain)"]

    WRITE_O --> NEXT
    WRITE --> NEXT
    BWRITE --> NEXT
    ERR --> NEXT
    NEXT --> MEMBERS

    MEMBERS -->|All done| ERRCHK{"Member errored?"}
    ERRCHK -->|Yes| STREAK["instanceErrors++"]
    ERRCHK -->|No| RESET["Reset error streak"]
    STREAK --> CB{"Errors >= 5?"}
    CB -->|Yes| QUAR["Quarantine asset"]
    CB -->|No| ITER

    ITER -->|All done| LINE["Resolve line and plant-flow events; gate run_command; write production and stage-specific members"]
    LINE -->|Tracked piece completed| SERIAL["Append station history"]
    SERIAL -->|Good handoff| LAST["Latch last_serial_* on this station"]
    LAST --> OUTCOME["Emit flow:serial on the engine bus"]
    SERIAL -->|Scrap| OUTCOME
    LINE --> MORE{"More substeps?"}
    MORE -->|Yes| STEP
    MORE -->|No| MERGE["Compare final values/quality against the previous tick's published state\nOne change per member; includes between-tick writes (inject, commands), even if reverted; omit in-tick reverts"]
    MERGE --> EMIT["Emit one tick:complete with snapshot + final delta"]
    EMIT --> OVERRUN{"Elapsed > 1.5x tickInterval?"}
    OVERRUN -->|Yes| OWARN["Emit tick-overrun warning"]
```

## Generator Dispatch

```mermaid
flowchart TD
    CFG["GeneratorConfig"] --> TOP{"config.type"}

    TOP -->|health-dependent| HDGEN["Health-Dependent Generator"]
    TOP -->|dynamic types| DYN["Dynamic/Transformer Generators"]
    TOP -->|leaf types| LEAF["Leaf Generator: exhaustive switch"]

    HDGEN --> LEAF

    subgraph Dynamic ["Dynamic Generators"]
        DYN --> FOL["first-order-lag"]
        DYN --> INT["integrator"]
        DYN --> TD["transport-delay"]
        DYN --> SRL["slew-rate-limiter"]
        DYN --> SO["second-order"]
        DYN --> HR["hysteresis-relay"]
        DYN --> WS["weighted-sum"]
        DYN --> EXPR["expression"]
        DYN --> GATE["gate"]
    end

    subgraph Leaf ["Leaf Generators"]
        LEAF --> SINE["sine"]
        LEAF --> NOISE["noise"]
        LEAF --> RW["random-walk"]
        LEAF --> STEP["step"]
        LEAF --> CORR["correlated"]
        LEAF --> SM["state-machine"]
        LEAF --> RAMP["ramp"]
        LEAF --> MRN["mean-reverting-noise"]
        LEAF --> TT["timetable"]
    end

    INPUT["resolveInput()"] --> MEMBER["member ref"]
    INPUT --> PARAM["param ref"]
    INPUT --> NESTED["nested generator"]
    DYN -.->|reads input| INPUT
    SCALAR["resolveScalarInput()"] --> SMEMBER["scalar member ref"]
    SCALAR --> SPARAM["scalar param ref"]
    SCALAR --> SNESTED["scalar nested generator"]
    GATE -.->|reads scalar input| SCALAR
```

## Engine Command Dispatch

```mermaid
flowchart LR
    CMD["engine.execute (async)"] --> SW{"command.type"}
    SW --> SP["spawn"]
    SW --> RM["removeAsset"]
    SW --> SETP["setParameter"]
    SW --> TF["triggerFault"]
    SW --> CF["clearFault"]
    SW --> PA["pause"]
    SW --> RE["resume"]
    SW --> SS["setSpeed"]
    SW --> UQ["unquarantine"]
    SW --> IM["invokeMethod\n(set-members, set-parameters,\nclear-faults, reset-lifecycle)"]
    SW --> LT["loadTemplate"]
    SW --> ULT["unloadTemplate"]
    SW --> RST["resetFactory"]
    SW --> EA["enableAdapter"]
    SW --> DA["disableAdapter"]

    SP --> RES["CommandResult: success/failure"]
    RM --> RES
    SETP --> RES
    TF --> RES
    CF --> RES
    PA --> RES
    RE --> RES
    SS --> RES
    UQ --> RES
    IM --> INV["engine.invokeMethod"]
    INV --> RES
    LT --> RES
    ULT --> RES
    RST["resetFactory"] --> RES
    EA --> FAC["AdapterFactory → start adapter"]
    FAC --> RES
    DA --> STOP["adapter.stop()"]
    STOP --> RES
```
