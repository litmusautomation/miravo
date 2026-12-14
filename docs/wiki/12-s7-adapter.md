# Classic S7 adapter

`packages/protocols/s7` exposes factory members through classic S7 absolute DB reads and writes. Public configuration and client limitations: https://miravo.litmus.io/docs/protocols/s7.

S7 is an opt-in native adapter. Snap7 1.4.2 comes from checksum-pinned `node-snap7@1.0.9` sources and is compiled with Miravo’s Node-API v8 binding. `process.dlopen` loads the resulting module; neither `bun:ffi` nor the legacy node-snap7 addon is used. Snap7 runs inside the simulator process; Node-API does not provide process isolation.

## Runtime boundaries

One native Snap7 server owns the factory endpoint. Its worker threads hand read/write requests to Bun through the bridge queue; the adapter services them against the current graph and engine write API. The Bun thread owns engine state. Reads observe encoded scalar values; writes decode complete members and use `runtime.setMembersAtomic`, preserving member type, range and access validation. Partial scalar writes and unmapped targets are refused.

### Request admission and completion

`native/bridge.cpp` bounds the waiting queue at 64 requests. Each valid request gets a 300 ms admission deadline from a monotonic clock before allocation and queue insertion. A full queue, shutdown or an elapsed deadline rejects the request. A worker that times out marks its queued request complete with failure; `take` skips completed or expired entries, so an expired queued write cannot mutate the engine later.

`NativeS7Server` polls the queue every 1 ms, handling at most 64 requests per turn. A successful native `take` holds the transaction mutex until `finish`. The Bun callback must remain synchronous: it reads the encoded snapshot or validates and applies a write, then calls `finish` in `finally`, including on validation failure. This prevents the waiting worker from timing out between admission and mutation. The 300 ms limit bounds admission, not execution or response delivery after admission. An admitted write can succeed even if its network acknowledgment is lost; clients must not infer that a timeout means no mutation occurred.

### Address ledger and module lifecycle

`mapping.ts` owns durable allocation in SQLite under `MIRAVO_HOME/protocol-state/s7/`. The CLI supplies the factory name as `mappingId`; its SHA256 selects the ledger file. Each asset owns a stable DB number. Member allocations retain their offsets after removal; new allocations append, and changed member types get new slots. Engine persistence and this ledger have separate lifetimes: `--fresh` resets engine state while preserving client addresses. Copy the ledger when backing up a factory. Exclusive file creation assigns one initializer; schema and version commit together. Existing incomplete files, incompatible schemas, failed integrity checks, orphan mappings and overlapping allocations fail closed with restoration guidance.

Request validation bounds a multi-item read or write by the negotiated PDU, not by Snap7's 20-item default: a job request and its answer must each fit the PDU, and the build patches `MaxVars` to 255 (the one-byte item count). Clients that read a whole device in one request, as Litmus Edge does, otherwise lose the connection past 20 tags.

`encoding.ts` owns big-endian scalar encoding and Siemens `STRING[254]` Latin-1 representation. Unsupported strings fail explicitly. `NativeS7Server.start()` in `native.ts` loads the module on the first server start, through `openLibrary()`; importing the package alone does not load it. The module stays cached until process exit, while each start/stop creates and destroys its server handle. An installation without the module can still run other protocols. The native build links Snap7 into the replaceable `miravo-s7.node` module on every platform; release packages include the shared library, `S7-NOTICES.txt` and corresponding patched source/CMake files under `s7-source/`. The rebuild payload includes checksum-pinned Node-API headers and their MIT license. Platform npm packages declare `AGPL-3.0-only AND LGPL-3.0-or-later`, matching the bundled components. `MIRAVO_S7_LIBRARY` selects a replacement library.

## Integration

The flow-injected `last_serial_history` can exceed `STRING[254]`. Both ledger and offline planner reserve its 256 bytes to keep subsequent offsets stable. Block reads return zero bytes within the reservation. Writes to the reserved range fail. The manifest and Edge S7 tags omit the field rather than expose truncated JSON. A custom model string with the same name remains mapped. Read the full latest history over OPC UA or MQTT where enabled, or use the [serial journal](04-cli.md#serial-journal).

Shared template schema and `ProtocolName` include `s7`; nearest-scope resolution applies. The CLI registers S7 as available but enables it only through a template or explicit flag. Boot reconciliation preserves persisted disables and uses explicit CLI overrides to reconfigure. Config persistence allows `mappingId`, host and port. Admin health/readiness includes S7, while metrics report client reads, writes and rejected writes.

Startup allocates and encodes the current engine graph before opening the listener. Initial conversion/allocation failure closes the store and prevents startup; later tick failures clear published blocks and report disconnected health until a successful update recovers.

A configured S7 port of `0` selects an automatic port. The TypeScript layer attempts native binds on up to 32 distinct cryptographically sampled ports in `49152–65535`; an explicit positive port gets one attempt. Each failed attempt destroys its own handle, while a successful bind retains the handle and reports the selected `boundPort`. The native API still receives a positive port; no native ABI change or pre-scan is involved. The CLI port flag and environment override also accept `0` for automatic allocation.

Adapter introspection contains `dataBlocks[]` with `dbNumber`, `assetId`, `byteLength` and `members[]`. Core manifest joins each member by asset ID and name, exposing `protocols.s7` with DB number, byte offset/length, address, source data type and access. CLI inspection and Console use this manifest. Litmus Edge apply and export map each S7 asset to one `Siemens S7` device (`networkAddress`, `networkPort`, slot `1`) with `DB` tags (`DB(bit)` for BOOL, address byte × 10) whose DB and offset come from the live manifest; offline export uses `planS7Layout` in `layout.ts`, the layout an empty ledger assigns. Value types: BOOL `bool`, UInt16 `uint`, Int32 `dint`, UInt32 `udint`, Float `real`, Double `lreal`, STRING `string`.

Classic DB communication is the compatibility boundary; symbolic addressing, optimized DBs, TIA project import and S7CommPlus are unsupported. Verify each client driver and selected mode separately. Diagram: [S7 flow](diagrams/12-s7-adapter.md).

## Validation evidence

Historical vendor runs below must not be treated as validation of a later binding.

### Litmus Edge: pre-Node-API run

Tested runtime: Snap7 1.4.2 through the former Bun FFI bridge. This run predates the Node-API migration; it does not establish Node-API-specific LE acceptance.

LE 4.4.0 Docker ARM64's Siemens S7 driver (`01E8B6CE-1D26-4215-8E4A-B5807F389E71`) read changing `lreal` boiler values and accepted typed Boolean writes with `Good` / status `0`. Independent Miravo REST reads confirmed `run_command` and resulting `running` state after false/true writes. The command was restored and the temporary LE device/tags removed. This verifies one classic driver path; the catalog's CPU family list is not four separate physical-family acceptance tests. `DB(bit)` addresses use decimal byte × 10 + bit, while numeric `DB` addresses use byte offsets. These address conventions describe that LE driver; the public S7 guide uses vendor-neutral client configuration.

### Litmus Edge: Node-API run (2026-10-21)

Tested runtime: the Node-API binding in a local Docker image, LE 4.4.0 Docker ARM64, with `chiller-001` on S7. Before the item-limit fix, one read of 21 or more tags dropped the connection (20 read `OK`). After it, the imported `Siemens S7` device read all 34 tags (`lreal`, `bool`, `uint`, `udint`, `string`) `OK`; numeric and Boolean values matched Miravo REST within one polling interval and strings matched exactly. A tag CSV from `miravo le export tags --protocol s7` imported 34 tags with no failures. Writes were not retested in this run.

### Ignition: UI verification (2026-10-19)

A successful run was reported on Miravo v0.14.1 with Ignition 8.3.6 b2026042713 and OPC UA module 10.3.6. The binding version was not verified; this is reported integration evidence, not proof for an exact source revision.

The Siemens S7-1500 Driver used classic absolute addressing, rack `0`, slot `1`, PDU `240` and timeout `2000 ms`. It connected to the Miravo host directly on its S7 port. The temporary asset was `s7-verify-boiler-001` (`hot-water-boiler`).

| Member | Address | Reported result |
| --- | --- | --- |
| `firing_rate` | `DB1,LREAL542` | Changing numeric value with Good quality |
| `run_command` | `DB1,X1646.0` | Boolean writes succeeded |
| `running` | `DB1,X1648.0` | Good Boolean reads; write rejected |

A false command independently appeared in Miravo, followed by Stopped / Running OFF after ramp-down. A true command restarted the boiler and restored the original command. Writing the read-only `running` member returned `Bad_ConfigurationError` without changing Miravo's running state. Disable/re-enable recovered CONNECTED and Good quality.

The temporary device, tags and boiler were removed. The original factory remained running with 10 assets. This verifies the reported classic-driver configuration, not other CPU-family modes or S7CommPlus.

## Native builds

`bun run scripts/build-s7-native.ts` builds for the host. Source archive extraction requires GNU or BSD tar; BusyBox tar does not support the selected subtree extraction. The Docker build installs GNU tar. Linux host detection requires the host's `ldd` on PATH and reads its version; merely installing an additional libc loader does not change the target. An unknown libc stops the build. Linux release/cross builds use digest-pinned GCC containers: manylinux 2.28 for glibc, Alpine 3.22.2 for musl. `MIRAVO_S7_CONTAINER_BUILD=1` forces the release container on a native Linux host; ARM needs a native runner or existing Docker emulation. macOS targets require the macOS SDK. Windows cross builds use `MIRAVO_ZIG` pointing to Zig 0.13.0; Linux uses GCC. Build and package creation validate the resulting library format, architecture and Linux libc against the target. Glibc artifacts must also require no symbol version newer than `GLIBC_2.28`; unknown/private glibc version requirements are refused. A native build on a newer host may fail this check: rebuild with `MIRAVO_S7_CONTAINER_BUILD=1` to use the pinned manylinux toolchain. A failed compilation or artifact validation removes the output library. Exact image digests live in the build script and shipped notices describe rebuilding the included source.
