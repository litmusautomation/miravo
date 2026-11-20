# Control Plane Diagrams

The MQTT control-plane transport is publish-only. Commands go through the admin HTTP server, which is authenticated; there is no inbound MQTT command topic.

## Topic Topology

```mermaid
flowchart LR
    ENGINE["Engine"] --> CP["Control Plane"]
    CP --> TRANSPORT["ControlPlaneTransport interface"]
    TRANSPORT --> MQTT["MQTTControlTransport"]
    MQTT --> ADAPTER["MQTTAdapter control surface"]

    ADAPTER --> TM["$miravo/name/metrics - retained, every 5 ticks"]
    ADAPTER --> TS["$miravo/name/state - retained, every 30 ticks"]

    SUBSCRIBER["MQTT subscribers"] -->|subscribe| TM
    SUBSCRIBER -->|subscribe| TS
```

## Metrics/State Publish Cycle

```mermaid
flowchart TD
    START["controlPlane.start"] --> INIT["Publish initial retained metrics + state"]
    INIT --> LISTEN["Subscribe to bus events"]

    LISTEN --> ONTICK["on tick:complete"]
    ONTICK --> MCHK{"Time to publish metrics?"}
    MCHK -->|Yes| MPUB["Publish metrics, retained"]
    MCHK -->|No| SCHK

    MPUB --> SCHK{"State dirty or interval reached?"}
    SCHK -->|Yes| SPUB["Publish state, retained"]
    SCHK -->|No| DONE["Wait for next tick"]

    LISTEN --> STRUCT["on asset/lifecycle/fault events"]
    STRUCT --> DIRTY["Mark state dirty"]
    DIRTY --> DONE

    STOP["controlPlane.stop"] --> UNSUB["Unsubscribe all bus events"]
    UNSUB --> TOMB["Publish empty retained tombstones"]
```

## Discovery Flow

The CLI resolves its admin target from a flag, environment variable or factory pointer. It does not discover factories through MQTT.

```mermaid
flowchart TD
    STATUS["CLI: miravo status"] --> RESOLVE["resolveFactoryTarget"]
    RESOLVE --> FLAG{"--admin-url provided?"}
    FLAG -->|Yes| URL["Use configured admin URL"]
    FLAG -->|No| ENV{"MIRAVO_ADMIN_URL set?"}
    ENV -->|Yes| URL
    ENV -->|No| POINTER["Inspect MIRAVO_HOME/detached.json"]
    POINTER --> VALID{"Pointer verified?"}
    VALID -->|Yes| URL
    VALID -->|No| ERROR["Refuse missing, stale or unreachable factory with fix hint"]
    URL --> HTTP["Read admin HTTP metrics, state and templates"]
    HTTP --> OUTPUT["Render status once, or poll every second with --watch"]
```
