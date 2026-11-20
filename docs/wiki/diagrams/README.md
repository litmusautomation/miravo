# Miravo System Diagrams

Mermaid diagrams explain the codebase to AI agents. Each file covers one domain.

## Domain Index

| File | Domain | What it covers |
| --- | --- | --- |
| `01-core-engine.md` | Engine core | Architecture, state machine, tick execution order, generator dispatch |
| `02-mqtt-adapter.md` | MQTT protocol | Startup/shutdown, onTick publish flow, backpressure + RBE, reconnect |
| `03-control-plane.md` | Control plane | Topic topology, metrics/state publish cycle |
| `04-cli.md` | CLI commands | Command tree (incl. adapter inspect, le export template, le export tags, le export dt), start flow, status/inject flow, init/add flow, content resolution. Console Tag Explorer at `/tags`. |
| `05-data-flow.md` | End-to-end | Config to MQTT + Sparkplug + OPC UA + Modbus + S7: full pipeline from YAML to published messages, address space updates, and register writes |
| `06-release.md` | Release & versioning | Versioning strategy, release flow, workflow jobs, npm publish order |
| `07-opcua-adapter.md` | OPC UA protocol | Architecture, server lifecycle, adapter lifecycle, onTick flow, dynamic asset tracking, address space mapping, data type/unit mapping, method projection, CLI integration |
| `08-new-adapter-checklist.md` | New adapter guide | Step-by-step checklist for adding a new protocol adapter: workspace, schema, CLI, Dockerfile, release pipeline, docs |
| `09-modbus-adapter.md` | Modbus TCP protocol | Architecture, adapter lifecycle, onTick buffer writes, register map layout, write-back path, type encoding, CLI integration (adapter inspect) |
| `10-admin-http-server.md` | Admin HTTP server | Route map (incl. `/api/catalog/*`, `/api/templates`) and command flow for the default Miravo admin surface |
| `12-s7-adapter.md` | Classic S7 | Native queue, durable DB/member allocation, validated writes and manifest |
| `11-litmus-edge-apply.md` | LE Apply / Cleanup | Apply and cleanup flows, ownership markers, resource mapping, plan states, credential resolution, resilience |

## When to update

Update the relevant diagram file whenever you complete work that changes:

- Business logic or execution flows
- State machines or lifecycle transitions
- Integration points between packages
- Schema shapes that appear in diagrams
- New commands, events, or protocol features

A task is NOT complete until the corresponding diagram reflects the change.
