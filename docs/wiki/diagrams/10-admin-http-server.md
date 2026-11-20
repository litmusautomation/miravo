# Admin HTTP Server Diagrams

Miravo's default HTTP and WebSocket API provides REST endpoints, real-time streaming, authentication and the embedded console.

## Route Map

```mermaid
flowchart TD
    CLI["CLI or external client"] --> ADMIN["Admin HTTP + WS server"]

    subgraph "Health & Observability"
        ADMIN --> HEALTH["GET /api/healthz"]
        ADMIN --> READY["GET /api/readyz"]
        ADMIN --> BOOT["GET /api/bootstrap"]
        ADMIN --> METRICS["GET /api/metrics"]
        ADMIN --> STATE["GET /api/state"]
    end

    subgraph "Auth"
        ADMIN --> AUTH_LOGIN["POST /api/auth/login"]
        ADMIN --> AUTH_STATUS["GET /api/auth/status"]
        ADMIN --> AUTH_LOGOUT["POST /api/auth/logout"]
        ADMIN --> AUTH_PW["PUT /api/auth/password"]
    end

    subgraph "Mutations"
        ADMIN --> COMMANDS["POST /api/commands"]
        ADMIN --> SHUTDOWN["POST /api/shutdown"]
        COMMANDS --> AUTH{"Valid session or Basic Auth?"}
        SHUTDOWN --> AUTH
        AUTH -->|"no auth"| R401["401 Unauthorized"]
        AUTH -->|"valid auth"| ENGINE["Engine.execute(command)"]
        ENGINE --> RESULT["CommandResult JSON"]
        ENGINE --> BROKER_CONFIG["MQTT/Sparkplug enableAdapter + reconfigure"]
        BROKER_CONFIG --> VALIDATE["Validate connection patch before interruption"]
        VALIDATE --> RECONNECT["Stop old session; start replacement"]
        RECONNECT --> RESULT
    end

    subgraph "Read-model APIs"
        ADMIN --> ASSETS["GET /api/assets/{id}"]
        ADMIN --> MODELS["GET /api/models/{name}"]
        ADMIN --> EVENTS["GET /api/events"]
        ASSETS --> ENG_DETAIL["engine.getAssetDetail()"]
        MODELS --> ENG_MODEL["engine.getModelSchema()"]
        EVENTS --> ENG_LOG["engine.getEventLog()"]
    end

    subgraph "Content catalog"
        ADMIN --> CAT_M["GET /api/catalog/models"]
        ADMIN --> CAT_MY["GET /api/catalog/models/{name}/yaml"]
        ADMIN --> CAT_T["GET /api/catalog/templates"]
        ADMIN --> CAT_TY["GET /api/catalog/templates/{id}/yaml"]
        ADMIN --> RUN_T["GET /api/templates"]
    end

    subgraph "WebSocket"
        ADMIN --> WS["GET /api/ws → upgrade"]
        WS --> WSHUB["WSHub"]
        WSHUB --> CHANNELS["tick | faults | lifecycle | assets | engine | adapters"]
    end

    subgraph "External-view commands"
        ADMIN --> VCMD["POST /api/view/commands"]
        ADMIN --> VPRE["OPTIONS /api/view/commands"]
        VPRE --> V204["204 + reflected Origin (no credentials)"]
        VCMD --> VCTRL{"Loopback bind + peer + Host?<br/>Auth on: control token?"}
        VCTRL -->|"no"| VDENY["401 / 403"]
        VCTRL -->|"yes"| ENGINE
    end

    subgraph "Integrations (LE)"
        ADMIN --> ENV_LIST["GET /api/integrations/le/targets"]
        ADMIN --> ENV_CREATE["POST /api/integrations/le/targets"]
        ADMIN --> ENV_TEST["POST /api/integrations/le/targets/test"]
        ADMIN --> ENV_GET["GET /api/integrations/le/targets/{id}"]
        ADMIN --> ENV_UPDATE["PUT /api/integrations/le/targets/{id}"]
        ADMIN --> ENV_DELETE["DELETE /api/integrations/le/targets/{id}"]
        ADMIN --> PLAN["POST /api/integrations/le/plan"]
        ADMIN --> APPLY_LE["POST /api/integrations/le/apply"]
        ADMIN --> CLEANUP_PLAN["POST /api/integrations/le/cleanup/plan"]
        ADMIN --> CLEANUP_LE["POST /api/integrations/le/cleanup"]
        ADMIN --> OPS["GET /api/integrations/le/operations"]
        ENV_LIST --> PFSTORE["~/.miravo/integrations/targets.json"]
        ENV_CREATE --> PFSTORE
        ENV_TEST --> PFSTORE
        ENV_TEST --> LE_API["LE GraphQL API"]
        ENV_GET --> PFSTORE
        ENV_UPDATE --> PFSTORE
        ENV_DELETE --> PFSTORE
        OPS --> OPSTORE["~/.miravo/integrations/operations.jsonl"]
        PLAN --> LE_API
        APPLY_LE --> LE_API
        CLEANUP_PLAN --> LE_API
        CLEANUP_LE --> LE_API
    end

    subgraph "Dashboard"
        ADMIN --> DASH["Static files / document SPA fallback"]
    end
```

## Command Request Flow

```mermaid
sequenceDiagram
    participant CLIENT as Client
    participant ADMIN as Admin HTTP server
    participant ENG as Engine

    CLIENT->>ADMIN: POST /api/commands with EngineCommand JSON
    ADMIN->>ADMIN: Validate session cookie or Basic Auth (view tokens never authorize commands)
    ADMIN->>ADMIN: JSON.parse and Zod validate
    alt No valid auth
        ADMIN-->>CLIENT: HTTP 401 with error body
    else Invalid JSON or invalid schema
        ADMIN-->>CLIENT: HTTP 400 with error body
    else Valid command
        ADMIN->>ENG: await engine.execute(command)
        ENG-->>ADMIN: CommandResult
        ADMIN-->>CLIENT: HTTP 200 with CommandResult JSON
    end
```

## WebSocket Connection Flow

```mermaid
sequenceDiagram
    participant CLIENT as Browser / WS client
    participant ADMIN as Admin server
    participant HUB as WSHub
    participant BUS as Event bus

    CLIENT->>ADMIN: GET /api/ws (upgrade request)
    ADMIN->>ADMIN: Validate session cookie or Basic Auth
    ADMIN->>ADMIN: Bun.upgrade()
    ADMIN-->>CLIENT: 101 Switching Protocols

    HUB->>CLIENT: runtime:snapshot {snapshot: RuntimeSnapshot}

    loop On each engine event
        BUS->>HUB: tick:complete / fault / lifecycle / asset / state-changed
        HUB->>HUB: Check channel subscription + backpressure
        alt Buffer OK
            HUB->>CLIENT: runtime:tick or runtime:event with revision
        else Backpressure exceeded
            HUB->>CLIENT: runtime:resync-required {revision, reason}
        end
    end

    CLIENT->>HUB: {"type":"subscribe","channels":["tick","faults"]}
    Note over HUB: Update channel set for this client
```

## Applied control resync

```mermaid
sequenceDiagram
    participant WRITER as CLI / method / protocol client
    participant RUNTIME as AssetRuntime
    participant HUB as WSHub
    participant VIEW as Read-only views
    WRITER->>RUNTIME: Parameter or member batch
    RUNTIME->>RUNTIME: Validate every write before applying
    alt Rejected input
        RUNTIME-->>WRITER: MemberWriteResult with reason and fix
        Note over HUB,VIEW: No successful-update notice
    else Applied batch (also while paused)
        RUNTIME->>HUB: runtime:changed {assetId}
        HUB->>VIEW: runtime:resync-required {revision, reason}
        VIEW->>HUB: Reconnect
        HUB-->>VIEW: runtime:snapshot with controls and parameters
    end
```

Speed, quarantine, pause-target and engine-state changes also emit `runtime:changed` after application. Engine-wide changes carry `{}` rather than a synthetic asset ID. Factory reset notifies after clearing assets, templates and lines. Fault, lifecycle and maintenance events also invalidate snapshots. Rejected controls and unchanged scheduler controls emit no resync. Ordinary tick evaluation continues to use deltas rather than control resyncs.

## Control token flow

```mermaid
sequenceDiagram
    participant USER as User + CLI
    participant ADMIN as Admin server
    participant VIEW as External view

    ADMIN->>ADMIN: Read home control-token (0600), or atomically create once
    ADMIN-->>VIEW: runtime:snapshot {controlTokenRequired, ...}
    alt Auth enabled
        USER->>ADMIN: miravo status --json
        ADMIN-->>USER: {viewToken, controlToken}
        Note over USER,VIEW: Clipboard to Connection; browser remembers per admin URL
    else Loopback --no-auth
        Note over VIEW: Controls work immediately, no paste
    end
    VIEW->>ADMIN: OPTIONS /api/view/commands (Origin)
    ADMIN-->>VIEW: 204 with the Origin reflected
    VIEW->>ADMIN: POST /api/view/commands (bearer only with auth on)
    ADMIN->>ADMIN: Check loopback bind + peer + Host, token if auth on, command type
    alt Allowed
        ADMIN->>ADMIN: engine.execute(command)
        ADMIN-->>VIEW: CommandResult, then runtime:resync-required
    else Denied
        ADMIN-->>VIEW: 401 / 403 envelope
    end
    Note over VIEW: Reload reuses remembered tokens; controlToken survives restart
    Note over USER,ADMIN: Reuse first ports; auth-enabled viewToken still rotates
```

## Console Bootstrap Flow

```mermaid
sequenceDiagram
    participant BROWSER as Browser
    participant SPA as Console SPA
    participant ADMIN as Admin server

    BROWSER->>ADMIN: GET /catalog or another console route
    ADMIN-->>BROWSER: Static assets / index.html
    BROWSER->>SPA: Boot React app
    Note over SPA: AuthGuard owns single bootstrap call
    SPA->>SPA: Restore safe same-tab cache from sessionStorage (runtime/query continuity, not auth bootstrap)
    SPA->>ADMIN: GET /api/bootstrap (single call via AuthGuard)
    alt Bootstrap error
        SPA-->>BROWSER: Show error panel (never grant auth from cache alone)
    else Session missing or expired
        ADMIN-->>SPA: {authenticated: false}
        SPA->>SPA: Clear persisted runtime/query state
        SPA-->>BROWSER: Hard redirect to /login
    else Session valid
        ADMIN-->>SPA: {authenticated: true, username, runtime: RuntimeSnapshot}
        SPA->>SPA: AuthGuard passes runtime to AppContent via render prop
        SPA->>SPA: Hydrate data without changing connection readiness
        SPA->>ADMIN: GET /api/ws
        ADMIN-->>SPA: runtime:snapshot
        SPA->>SPA: Mark link live and enable engine controls
        Note over SPA: Link loss disables submission; dialogs retain drafts and explain the wait
        Note over SPA: Late ordinary HTTP refreshes cannot mark a dropped link live
        Note over SPA,ADMIN: Structural WS notices reopen the stream for a full snapshot; ordinary ticks cannot finish resync
    end
```

## Shutdown Request Flow

```mermaid
sequenceDiagram
    participant CLIENT as Client
    participant ADMIN as AdminHTTPServer
    participant SHUTDOWN as ShutdownController
    participant ENG as Engine

    CLIENT->>ADMIN: POST /api/shutdown
    ADMIN->>ADMIN: Validate session cookie or Basic Auth
    ADMIN->>SHUTDOWN: requestShutdown(reason)
    ADMIN-->>CLIENT: HTTP 200 {status:"shutting_down"}
    Note over CLIENT: Response means accepted, not fully stopped
    SHUTDOWN->>SHUTDOWN: run cleanup stage
    SHUTDOWN->>ADMIN: stop admin HTTP and WS resources
    SHUTDOWN->>ENG: await engine.stop(reason)
```


## Protocol Configuration

```mermaid
flowchart LR
    Console[Current settings → Edit] --> Command[enableAdapter with reconfigure]
    Command --> Validate[Validate supported fields and credentials]
    Validate -->|invalid| Keep[Keep active adapter and saved settings]
    Validate -->|valid| Stop[Stop enabled adapter]
    Stop --> Start[Start with candidate settings]
    Start -->|success| Save[Commit config and persist]
    Start -->|failure| Disabled[Disabled with last successful config]
    Save --> Restore[Restore enabled listener or disabled config on startup]
```
