# CLI Diagrams

## Command Tree

```mermaid
flowchart TD
    MIRAVO["miravo"] --> START["start - run factory"]
    MIRAVO --> STATUS["status - monitor factory"]
    MIRAVO --> INJECT["inject - trigger/clear faults"]
    MIRAVO --> MODELS["models"]
    MIRAVO --> TEMPLATES["templates"]
    MIRAVO --> STOP["stop - stop the factory"]
    MIRAVO --> LOGS["logs - stream or --no-follow history"]
    MIRAVO --> SPAWN["spawn - add assets"]
    MIRAVO --> REMOVE["remove - remove asset"]
    MIRAVO --> PAUSE["pause / resume"]
    MIRAVO --> SPEED["speed - set time multiplier"]
    MIRAVO --> SET["set - override a numeric parameter"]
    MIRAVO --> SKILL["skill install - one shared skill copy, Claude Code link"]
    MIRAVO --> PROBE["probe - verify protocol traffic"]
    MIRAVO --> RESET["reset - reset factory"]
    MIRAVO --> LOAD["load - add template assets"]
    MIRAVO --> UNLOAD["unload - remove a template"]
    MIRAVO --> ADAPTER["adapter"]
    MIRAVO --> LE["le - Litmus Edge group"]
    MIRAVO --> INIT["init - create env folder"]
    MIRAVO --> VALIDATE["validate - schema/layout + model compilation + parameter bounds"]
    MIRAVO --> LINT["lint - realism warnings"]
    MIRAVO --> COMPLETION["completion - print shell completion script"]

    MODELS --> ML["list - discover models (--source filter)"]
    MODELS --> MI["inspect - show model details"]
    MODELS --> MA["add - blank, --from copy, or --kind scaffold"]
    MA --> MK["--kind rotating | thermal | packaging: five signals, wear, stop precursor, Maintain"]

    TEMPLATES --> TL["list - discover templates (--source filter)"]
    TEMPLATES --> TI["inspect - show template details"]
    TEMPLATES --> TR["remove - delete personal env folder"]

    ADAPTER --> AE["enable <name> - enable adapter"]
    ADAPTER --> AD["disable <name> - disable adapter"]
    ADAPTER --> AI["inspect [name] - tag map"]

    LE --> EXPORT["export - generate LE import files"]
    LE --> APPLY["apply - apply to Litmus Edge (--target support)"]
    LE --> CLEANUP["cleanup - remove managed resources (--target support)"]
    LE --> ENVROOT["target - saved LE targets"]
    EXPORT --> LETMPL["template - offline full LE JSON + tags CSV"]
    EXPORT --> LET["tags - LE DeviceHub tag CSV (requires running Miravo)"]
    EXPORT --> LEDT["dt - LE Digital Twin JSON (offline)"]
    ENVROOT --> EL["list - saved targets"]
    ENVROOT --> EA["add - save LE target (token via stdin or prompt)"]
    ENVROOT --> EI["inspect <id|label> - show target details"]
    ENVROOT --> EU["update <id|label> - edit saved target"]
    ENVROOT --> ER["remove <id|label> - delete saved target"]
    ENVROOT --> ET["test <id|label> - check LE connectivity"]

    COMPLETION --> CB["bash - static Bash completion"]
    COMPLETION --> CZ["zsh - static Zsh completion"]
    COMPLETION --> CF["fish - static Fish completion"]
```

View requests use the installed skill, not a `miravo view` command. For templates without a matching Console floor, the agent builds and opens the plant kit in the same turn; its areas repack to fit the canvas and Fit centers the visible drawing. See [`../13-floor.md`](../13-floor.md).

See `docs/wiki/diagrams/11-litmus-edge-apply.md` for detailed LE apply/cleanup flows.

## Start Command Flow

```mermaid
flowchart TD
    CLI["miravo start"] --> TMPL{"-t/--template provided?"}
    TMPL -->|Yes| LOAD["Load template YAML"]
    TMPL -->|No| DISC["Auto-discover: cwd > local > built-in"]
    DISC --> INPUT{"TTY and not -d/--no-input?"}
    INPUT -->|Yes| CAT["Category-sort built-ins (Industrial/Stress)"]
    CAT --> PICKER["Render picker: default template first, empty runtime available"]
    INPUT -->|No| DEFAULT["Use default built-in template"]

    LOAD --> VALIDATE["Validate template + models"]
    PICKER --> VALIDATE
    DEFAULT --> VALIDATE

    VALIDATE --> PROTO["Resolve protocol selection"]
    PROTO --> MQTT_CHECK{"--no-mqtt?"}
    MQTT_CHECK -->|Yes| MQTT_OFF["MQTT disabled"]
    MQTT_CHECK -->|No| MQTT_ON["MQTT enabled (default)"]
    PROTO --> OPCUA_CHECK{"--opcua?"}
    OPCUA_CHECK -->|Yes| OPCUA_ON["OPC UA enabled"]
    OPCUA_CHECK -->|No| OPCUA_OFF["OPC UA disabled (default)"]
    PROTO --> MODBUS_CHECK{"--modbus?"}
    MODBUS_CHECK -->|Yes| MODBUS_ON["Modbus TCP enabled"]
    MODBUS_CHECK -->|No| MODBUS_OFF["Modbus TCP disabled (default)"]

    MQTT_ON --> DRY{"-d/--dry-run?"}
    MQTT_OFF --> DRY
    OPCUA_ON --> DRY
    OPCUA_OFF --> DRY
    MODBUS_ON --> DRY
    MODBUS_OFF --> DRY
    DRY -->|Yes| SUMMARY["Print summary, exit 0"]
    DRY -->|No| SHUT["Create shutdown controller first"]
    SHUT --> ENGINE["Create engine"]

    ENGINE --> REG["Register models"]
    REG --> SPAWN["Spawn assets from template"]
    SPAWN --> REGADAPT["Register adapter factories via engine.registerAvailableAdapter()"]
    REGADAPT --> EVENTS["Subscribe to engine events"]
    EVENTS --> SUMLOOP["Start periodic summary"]
    SUMLOOP --> RUN["engine.start() restores snapshot first"]
    RUN --> ADAPTERS["beforeRun hook reconciles adapters before scheduler starts"]
    ADAPTERS --> ADMIN["Start admin HTTP server after final adapter state is known"]
    ADMIN --> CTRL["Create/rewire publish-only MQTT control plane from adapter lifecycle"]
    CTRL --> BANNER["Print startup banner from post-restore runtime state"]
    RUN --> SIGNALS["Signal handler requests shutdown"]
    SIGNALS --> FIRST["First signal: arm force-exit handlers + coalesce Bun-forwarded duplicate SIGINT"]
    FIRST --> CLEAN["Owner runs ordered cleanup"]
    CLEAN --> STOPENG["cleanup tasks -> engine.stop() (parallel adapter drain, 5s per adapter)"]
    STOPENG --> RENDER{"Final render mode"}
    RENDER -->|pretty| BOX["Rounded shutdown summary box - works on non-TTY stdout too"]
    RENDER -->|plain| PLAIN["Plain shutdown summary"]
    RENDER -->|json| JSONSUM["Structured JSON shutdown summary"]
    RENDER -->|silent| NOSUM["Suppress summary output"]
    BOX --> FINALIZE["Run finalize tasks"]
    PLAIN --> FINALIZE
    JSONSUM --> FINALIZE
    NOSUM --> FINALIZE
    FINALIZE --> EXIT0["Exit 0"]
    FIRST --> FORCE["Later second signal: force exit 1"]
```

## Status Command Flow

```mermaid
flowchart TD
    CLI["miravo status"] --> ADMIN["Resolve factory: --admin-url, MIRAVO_ADMIN_URL, MIRAVO_HOME pointer"]

    ADMIN --> MODE{"--watch?"}
    MODE -->|No| SNAP["Fetch /api/metrics + /api/state once"]
    MODE -->|Yes| WATCH["Poll /api/metrics + /api/state"]

    SNAP --> FMT{"--json?"}
    FMT -->|Yes| JSON["Output JSON object"]
    FMT -->|No| INST{"--asset?"}
    INST -->|Yes| DETAIL["Render asset detail"]
    INST -->|No| OVERVIEW["Render Templates + Standalone sections"]

    WATCH --> RENDER["Re-render on each poll"]
    RENDER --> JWATCH{"--json?"}
    JWATCH -->|Yes| NDJSON["NDJSON: one object per line"]
```

## Inject Command Flow

```mermaid
flowchart TD
    CLI["miravo inject"] --> ADMIN["Resolve admin URL"]
    ADMIN --> STATE0["Fetch /api/state"]
    STATE0 --> ARGS{"Both args provided?"}

    ARGS -->|No| TTY{"Is TTY?"}
    TTY -->|No| ERR["Error: requires TTY or both args"]
    TTY -->|Yes| STATE["Use /api/state payload"]
    STATE --> PICK1["Pick asset interactively"]
    PICK1 --> PICK2{"--clear?"}
    PICK2 -->|Yes| PICKACT["Pick from active faults"]
    PICK2 -->|No| PICKALL["Pick from all model faults"]
    PICKACT --> CONFIRM["Confirm action"]
    PICKALL --> CONFIRM

    ARGS -->|Yes| BUILD["Build EngineCommand"]
    CONFIRM --> BUILD

    BUILD --> MODE{"Fault action?"}
    MODE -->|Default| IMMEDIATE["triggerFault: activate immediately"]
    MODE -->|--gradual| GRADUAL["triggerFault + gradual: true\nRequire precursor; preserve a running ramp"]
    MODE -->|--clear| CLEAR["clearFault: clear active fault or cancel precursor"]
    IMMEDIATE --> POST["POST /api/commands"]
    GRADUAL --> POST
    CLEAR --> POST
    POST --> RESULT{"Success?"}
    RESULT -->|Yes| OK["Log success"]
    RESULT -->|No| FAIL["Log error + fix; domain rejection exits 3\nAlready-inactive clear warns and exits 0"]
```

## Init / Add Command Flow

```mermaid
flowchart TD
    CLI_INIT["miravo init <id> --from <source>"] --> CAT_I["createCatalog()"]
    CAT_I --> RES_I["resolveTemplateIdentifier(source)"]
    RES_I --> COPY_I["Copy entry to current dir or $MIRAVO_HOME/templates/<id>/"]
    COPY_I --> REGISTER_I["Referenced models resolve to built-in shared library"]

    CLI_ADD["miravo models add <name> --from <source>"] --> CAT_A["createCatalog()"]
    CAT_A --> RES_A["resolveCatalogModel(catalog, source)"]
    RES_A --> MKDIR_A["use current env folder"]
    MKDIR_A --> COPY_A{"--force or not exists?"}
    COPY_A -->|Yes| ATOMIC_A["Atomic copy: write .tmp + rename"]
    COPY_A -->|No| SKIP_A["Skip with message"]
    ATOMIC_A --> AUTOREG["Auto-register in entry if model is referenced"]
```

## Template Discovery

```mermaid
flowchart LR
    INPUT["Template id/name/path"] --> CWD["1. cwd: current template bundle"]
    CWD -->|Not found| PERSONAL["2. personal: ~/.miravo/templates/<bundle>/"]
    PERSONAL -->|Not found| NS["3. namespace: ~/.miravo/templates/<namespace>/<bundle>/"]
    NS -->|Not found| BUILTIN["4. builtin: @miravo/content templates"]
    CWD -->|Found| RESULT["Resolved template bundle"]
    PERSONAL -->|Found| RESULT
    NS -->|Found| RESULT
    BUILTIN -->|Found| RESULT
    BUILTIN -->|Not found| ERR["TemplateBundleNotFoundError"]
```

## Agent verification

```mermaid
flowchart TD
    Request[Requested measurement] --> Runtime[Identify running plant and asset]
    Runtime --> Map[Find the member and protocol address]
    Map --> Probe[Read on a supported local endpoint]
    Map --> Client[Read at the requested destination]
    Probe --> Local[Report observed protocol sample]
    Client -->|Matching value and time window| Confirmed[Report receipt at destination]
    Client -->|No access or no fresh sample| Gap[Report delivery unverified]
```
