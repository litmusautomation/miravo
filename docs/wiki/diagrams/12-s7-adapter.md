# Classic S7 flow

```mermaid
flowchart LR
    Client[Classic S7 client] --> Native[Snap7 server worker]
    Native --> Queue[Bounded queue: 64 requests]
    Queue -->|take: admit before 300 ms deadline| Binding[Node-API module]
    Binding --> Adapter[Bun S7 adapter]
    Graph[Asset graph on tick] --> Adapter
    Ledger[(Durable DB and member ledger)] --> Adapter
    Adapter -->|read: encoded scalar| Binding
    Adapter -->|write: decode and validate| Engine[Runtime setMembersAtomic]
    Engine --> Graph
    Binding -->|finish: result and release mutex| Native
    Adapter --> Manifest[Core manifest: protocols.s7]
    Manifest --> Inspect[CLI inspect and Console]
```

Factory name selects a separate address ledger. Removed mappings retain reservations; restoring engine state does not recycle addresses. Native worker threads never mutate engine state directly.

Each successful `take` holds the bridge mutex through synchronous read/write processing. The Bun adapter calls `finish` in `finally`; it must not await inside this transaction. Expired queued requests are rejected before reaching the engine. The 300 ms deadline controls admission, not the completion time of an admitted transaction. A committed write whose reply is lost can still have an ambiguous client outcome.
