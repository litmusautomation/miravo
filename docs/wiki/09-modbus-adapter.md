# Stable Modbus register map

Station instance definitions append production members after model definitions in a fixed order: state, labels/reason, good/scrap, ideal/actual cycles, seven state times, scheduled seconds, run_id. The allocator sizes blocks from these per-instance definitions; String members are skipped. Non-station instances keep their model's original definitions. LE static planning uses the same station augmentation and allocator.

## Allocation

The shared pure allocator is `packages/protocols/modbus/src/register-allocator.ts` (`allocateRegisterBlocks`). Both the runtime adapter and LE static planner use it.

- Assets follow first-seen graph insertion order: template declaration/spawn order, not alphabetical IDs.
- Members follow compiled model declaration order, not alphabetical names. String members are skipped.
- Each asset reserves its required registers rounded up to a multiple of 16. Its base is the end of the previous block. String-only assets reserve zero registers.
- Example: two Float members start at addresses 0 and 2; the next asset starts at 16. Addresses are zero-based.

## Run stability

The adapter retains active blocks and an allocation high-water mark for the run. Removing an asset leaves a gap that reads zero. New assets, including re-added IDs, append after the highest allocated block. Existing blocks never move, and gaps are never reused, even after all assets are removed. Member edits cannot extend a reserved block into its neighbor.

Adapter restart/reset discards allocation state. The same template and models produce the same fresh layout; changing declarations may change addresses on the next run. This intentionally replaces the old alphabetical, sequential layout.

The map is capped at 65,536 registers. Truncation preserves the actionable warning: reduce assets or use MQTT/OPC UA for full coverage.

## Wire behaviour

The server is `packages/protocols/modbus/src/server.ts` (own MBAP framing, no third-party Modbus library). Policy lives in `adapter.ts`.

- Function codes: FC03 read holding, FC04 read input, FC06 write single, FC16 write multiple. Every other code (FC01/02/05/15 coils and discrete inputs, FC08, FC43, unknown) returns exception `01` Illegal Function. The map has no coils.
- FC04 mirrors FC03 (same registers, same values). Litmus Edge exports configure holding registers only (`H`), so the mirror is harmless and lets generic clients read via either function.
- Unit ID: any value is accepted and echoed.
- Reads: quantity outside 1–125 returns `03`. The whole range must lie below the allocation high-water mark (`totalRegisters`: padding and removal gaps read zero); otherwise, or before the first tick, `02`.
- Writes: FC16 quantity 1–123 with a matching byte count, else `03`. Each register must belong to a `readwrite`/`write` member and cover it fully (both words of a 32-bit value), else `02`. The decoded values then go through `AssetRuntime.setMembersAtomic`, grouped per asset; a rejection (non-finite float, outside `eu_range`, wrong type) returns `03` and the register buffer is not touched. Rejections for not-writable/unknown members map to `02`. Every rejection (including unmapped/read-only addresses) increments `AdapterMetrics.rejectedWrites` and is rate-limit logged by `RejectedWriteLog` (first per member/register warns, then one summary per 10 s); it is not an engine error and does not touch `errorsCount`.
- 32-bit values: big-endian word and byte order (`AB CD`).

## Client metrics

`getMetrics().clients` = `{ active, reads, writes }`. `active` is the open socket count (`EmbeddedModbusTCPServer.connectionCount`). `reads` counts FC03/FC04 replies and `writes` counts FC06/FC16 replies that are not exception frames, since server start. Rejected or malformed requests are not counted (rejections go to `rejectedWrites`). `connected` only means the server is listening.

## Inspection and LE

`GET /api/manifest` joins Modbus entries by asset ID/member. Existing `miravo adapter inspect modbus` and `--json` output, Console Tags, and live LE planning use these addresses. No new endpoints are introduced.

Offline LE planning allocates all Modbus-scoped assets in template order before applying export filters, using the same pure allocator. After runtime additions/removals, live LE planning uses manifest addresses instead of reconstructing a fresh layout.

See [adapter diagrams](diagrams/09-modbus-adapter.md) and the English/French web Modbus guides (`packages/web/src/content/docs/*/(start)/protocols/modbus.mdx`), which hold the register allocation rules, network exposure and client examples.
