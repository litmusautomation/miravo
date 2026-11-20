import type {
  AdapterMetrics,
  AssetGraphSnapshot,
  MemberScalar,
  MemberWriteResult,
  ProtocolAdapter,
  ProtocolConfig,
} from "@miravo/shared";
import {
  DEFAULT_MODBUS_PORT,
  isValidPort,
  ProtocolAdapterError,
  RejectedWriteLog,
} from "@miravo/shared";
import { z } from "zod";
import type { RegisterMap } from "./register-map.ts";
import { buildRegisterMap, graphChanged } from "./register-map.ts";
import type { ModbusExceptionCode } from "./server.ts";
import { EmbeddedModbusTCPServer, MODBUS_EXCEPTION } from "./server.ts";
import { readFromBuffer, writeToBuffer } from "./type-mapper.ts";

// ---------------------------------------------------------------------------
// Narrow bus interface (emit-only — Modbus needs no subscriptions)
// ---------------------------------------------------------------------------

export interface ModbusAdapterBus {
  emit(type: "engine:error", event: { readonly error: Error; readonly context: string }): void;
  emit(type: "engine:warn", event: { readonly message: string; readonly context: string }): void;
  emit(type: "engine:debug", event: { readonly message: string; readonly context: string }): void;
}

// ---------------------------------------------------------------------------
// Engine write-back interface (narrow, for testability)
// ---------------------------------------------------------------------------

export interface ModbusWriteTarget {
  readonly runtime: {
    setMembersAtomic(
      assetId: string,
      writes: readonly Readonly<{ member: string; value: MemberScalar }>[],
    ): MemberWriteResult;
  };
}

// ---------------------------------------------------------------------------
// Internal config schema (validated on start)
// ---------------------------------------------------------------------------

const ModbusAdapterConfigSchema = z.object({
  port: z.number().int().min(0).max(65535).default(DEFAULT_MODBUS_PORT),
  host: z.string().default("127.0.0.1"),
});

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

type ModbusAdapterState = "stopped" | "starting" | "running" | "stopping";

// ---------------------------------------------------------------------------
// ModbusAdapter
// ---------------------------------------------------------------------------

/**
 * Modbus TCP adapter: deterministic register mapping and optional write-back.
 * Does not expose per-point timestamps on the wire (registers only). New
 * protocol adapters that surface time must use Unix epoch ms — see
 * `docs/wiki/07-protocol-adapter-timestamps.md`.
 */
export class ModbusAdapter implements ProtocolAdapter {
  readonly name = "modbus";

  readonly #bus: ModbusAdapterBus | undefined;
  readonly #engine: ModbusWriteTarget | undefined;

  #state: ModbusAdapterState = "stopped";
  #stopPromise: Promise<void> | null = null;

  #server: EmbeddedModbusTCPServer | null = null;
  #registerMap: RegisterMap | null = null;

  // Coalescing
  #pendingSnapshot: AssetGraphSnapshot | null = null;
  #drainPromise: Promise<void> | null = null;

  // Metrics
  #messagesPublished = 0;
  #messagesAttempted = 0;
  #messagesFiltered = 0;
  #errorsCount = 0;
  readonly #rejectedWrites = new RejectedWriteLog({
    adapter: "Modbus",
    warn: (message) =>
      this.#bus?.emit("engine:warn", { message, context: "modbus:write-rejected" }),
  });
  #lastPublishMs = 0;

  constructor(bus?: ModbusAdapterBus, engine?: ModbusWriteTarget) {
    this.#bus = bus;
    this.#engine = engine;
  }

  // -------------------------------------------------------------------------
  // start()
  // -------------------------------------------------------------------------

  async start(config: ProtocolConfig): Promise<void> {
    if (this.#state !== "stopped") {
      throw new ProtocolAdapterError(
        "modbus",
        `Cannot start: adapter is currently ${this.#state}.`,
        this.#state === "starting"
          ? "Wait for the current start to complete."
          : "Call stop() first.",
      );
    }

    this.#state = "starting";
    let server: EmbeddedModbusTCPServer | null = null;

    try {
      // Parse config
      const parsed = ModbusAdapterConfigSchema.safeParse(config);
      if (!parsed.success) {
        throw new ProtocolAdapterError(
          "modbus",
          `Invalid Modbus config: ${parsed.error.issues.map((i) => i.message).join(", ")}`,
          "Check the `protocols.modbus` section in your .miravo.yaml template.",
        );
      }
      const { port, host } = parsed.data;

      // Create and start server
      server = new EmbeddedModbusTCPServer();
      await server.start(
        { port, host },
        {
          readableRegisters: () => this.#registerMap?.totalRegisters ?? 0,
          write: (address, values) => this.#handleWrite(address, values),
        },
      );

      // Check for concurrent stop during async gap
      this.#throwIfStopped();

      // Commit state
      this.#server = server;
      server = null; // Prevent rollback cleanup
      this.#registerMap = null; // Will be built on first tick
      this.#messagesPublished = 0;
      this.#messagesAttempted = 0;
      this.#messagesFiltered = 0;
      this.#errorsCount = 0;
      this.#rejectedWrites.reset();
      this.#lastPublishMs = 0;
      this.#pendingSnapshot = null;
      this.#drainPromise = null;

      this.#state = "running";
    } catch (error) {
      // Rollback: only clean up uncommitted server
      if (server) {
        await server.stop().catch(() => {});
      }

      if (this.#state === "starting") {
        this.#state = "stopped";
      }

      const adapterError =
        error instanceof ProtocolAdapterError
          ? error
          : new ProtocolAdapterError(
              "modbus",
              `Failed to start Modbus adapter: ${error instanceof Error ? error.message : String(error)}`,
              "Check Modbus port/network settings and retry.",
            );

      this.#errorsCount++;
      this.#bus?.emit("engine:error", { error: adapterError, context: "modbus:start" });
      throw adapterError;
    }
  }

  // -------------------------------------------------------------------------
  // onTick()
  // -------------------------------------------------------------------------

  async onTick(graph: AssetGraphSnapshot): Promise<void> {
    if (this.#state !== "running") return;

    this.#pendingSnapshot = graph;

    if (this.#drainPromise) {
      await this.#drainPromise;
      return;
    }

    const drainPromise = this.#drainPendingSnapshots();
    this.#drainPromise = drainPromise;
    try {
      await drainPromise;
    } finally {
      if (this.#drainPromise === drainPromise) {
        this.#drainPromise = null;
      }
    }
  }

  // -------------------------------------------------------------------------
  // stop()
  // -------------------------------------------------------------------------

  async stop(): Promise<void> {
    if (this.#state === "stopped") return;

    if (this.#state === "stopping" && this.#stopPromise) {
      await this.#stopPromise;
      return;
    }

    this.#state = "stopping";
    this.#stopPromise = this.#performStop();
    try {
      await this.#stopPromise;
    } finally {
      this.#state = "stopped";
      this.#stopPromise = null;
    }
  }

  // -------------------------------------------------------------------------
  // getMetrics()
  // -------------------------------------------------------------------------

  getMetrics(): AdapterMetrics {
    return {
      connected: this.#server !== null && this.#state === "running",
      messagesPublished: this.#messagesPublished,
      messagesAttempted: this.#messagesAttempted,
      messagesFiltered: this.#messagesFiltered,
      errorsCount: this.#errorsCount,
      rejectedWrites: this.#rejectedWrites.total,
      lastPublishMs: this.#lastPublishMs,
      clients: {
        active: this.#server?.connectionCount ?? 0,
        reads: this.#server?.readsServed ?? 0,
        writes: this.#server?.writesServed ?? 0,
      },
    };
  }

  // -------------------------------------------------------------------------
  // introspect()
  // -------------------------------------------------------------------------

  introspect(): Record<string, unknown> {
    const entries = this.#registerMap?.entries ?? [];
    return {
      registers: entries.map((e) => ({
        address: e.registerAddress,
        count: e.registerCount,
        asset: e.assetId,
        member: e.memberName,
        type: e.encoding,
        access: e.access === "readwrite" ? "rw" : "ro",
      })),
      totalRegisters: this.#registerMap?.totalRegisters ?? 0,
    };
  }

  // -------------------------------------------------------------------------
  // Internal: drain loop
  // -------------------------------------------------------------------------

  async #drainPendingSnapshots(): Promise<void> {
    while (this.#state === "running") {
      const snapshot = this.#pendingSnapshot;
      if (!snapshot) return;
      this.#pendingSnapshot = null;
      this.#processGraph(snapshot);
    }
  }

  #processGraph(snapshot: AssetGraphSnapshot): void {
    const buffer = this.#server?.buffer;
    if (!buffer) return;

    const start = performance.now();

    // Rebuild register map if assets or members changed
    if (!this.#registerMap || graphChanged(snapshot, this.#registerMap)) {
      // Clear removed members and block gaps before writing the current values.
      buffer.fill(0);
      this.#registerMap = buildRegisterMap(snapshot, this.#registerMap?.allocation);

      // Accumulate skipped string members count across rebuilds
      this.#messagesFiltered += this.#registerMap.skippedMembers.length;

      // Log first few skipped members at debug level (cap to avoid log spam at scale)
      const maxSkipDebugMessages = 5;
      for (
        let i = 0;
        i < Math.min(this.#registerMap.skippedMembers.length, maxSkipDebugMessages);
        i++
      ) {
        const skipped = this.#registerMap.skippedMembers[i];
        if (skipped) {
          this.#bus?.emit("engine:debug", {
            message: `${skipped.reason} Remove the String member or change its data type.`,
            context: "modbus:register-map",
          });
        }
      }
      if (this.#registerMap.skippedMembers.length > maxSkipDebugMessages) {
        this.#bus?.emit("engine:debug", {
          message: `...and ${this.#registerMap.skippedMembers.length - maxSkipDebugMessages} more string members skipped. Remove String members from models or change their data type.`,
          context: "modbus:register-map",
        });
      }

      // Warn if register map was truncated (too many sensors for 65536-register address space)
      if (this.#registerMap.truncated) {
        this.#bus?.emit("engine:warn", {
          message:
            `Modbus register map truncated: ${this.#registerMap.entries.length} sensors mapped, ` +
            `${this.#registerMap.totalRegisters} registers used out of 65536 max. ` +
            "Remaining sensors are not exposed via Modbus. Reduce the number of assets or use MQTT/OPC UA for full coverage.",
          context: "modbus:register-map",
        });
      }
    }

    // Write all mapped values to the buffer
    for (const entry of this.#registerMap.entries) {
      this.#messagesAttempted++;

      const node = snapshot.assets.get(entry.assetId);
      if (!node) continue;

      const memberValue = node.members.get(entry.memberName);
      if (!memberValue) continue;

      try {
        // Snapshot the register bytes before writing to detect actual changes
        const regBytes = entry.registerCount * 2;
        const prevHi = buffer.readUInt16BE(entry.byteOffset);
        const prevLo = regBytes > 2 ? buffer.readUInt16BE(entry.byteOffset + 2) : 0;

        writeToBuffer(buffer, entry.byteOffset, memberValue.value, entry.encoding);

        // Compare raw register bytes — avoids Float32 vs Float64 precision mismatch
        const newHi = buffer.readUInt16BE(entry.byteOffset);
        const newLo = regBytes > 2 ? buffer.readUInt16BE(entry.byteOffset + 2) : 0;

        if (prevHi !== newHi || prevLo !== newLo) {
          this.#messagesPublished++;
        } else {
          this.#messagesFiltered++;
        }
      } catch (error) {
        this.#errorsCount++;
        this.#bus?.emit("engine:error", {
          error: error instanceof Error ? error : new Error(String(error)),
          context: "modbus:tick",
        });
      }
    }

    this.#lastPublishMs = performance.now() - start;
  }

  /** Bound Modbus TCP port after start(); undefined when stopped. */
  get port(): number | undefined {
    const port = this.#server?.port;
    return isValidPort(port) ? port : undefined;
  }

  // -------------------------------------------------------------------------
  // Internal: write handler (called by the server for FC 06 / FC 16)
  // -------------------------------------------------------------------------

  /**
   * Validates a write against the register map and applies it to the engine.
   * The whole request is rejected (nothing applied for a failing asset batch) when:
   * - any register in the range is unmapped, padding, or read-only, or a member is only partially covered
   *   -> exception 02 (Illegal Data Address)
   * - the engine rejects a decoded value (non-finite float, out of `eu_range`, wrong type)
   *   -> exception 03 (Illegal Data Value)
   */
  #handleWrite(startAddress: number, values: Buffer): ModbusExceptionCode | undefined {
    const map = this.#registerMap;
    if (this.#state !== "running" || !map || !this.#engine) {
      return MODBUS_EXCEPTION.ILLEGAL_DATA_ADDRESS;
    }

    const registerCount = values.length / 2;
    const batches = new Map<string, Array<{ member: string; value: MemberScalar }>>();
    let offset = 0;
    while (offset < registerCount) {
      const entry = map.byAddress.get(startAddress + offset);
      if (
        !entry ||
        (entry.access !== "readwrite" && entry.access !== "write") ||
        offset + entry.registerCount > registerCount
      ) {
        this.#rejectedWrites.record(
          `register ${startAddress + offset}`,
          "register is unmapped, read-only, or only partly covered by the request.",
        );
        return MODBUS_EXCEPTION.ILLEGAL_DATA_ADDRESS;
      }
      const batch = batches.get(entry.assetId) ?? [];
      batch.push({
        member: entry.memberName,
        value: readFromBuffer(values, offset * 2, entry.encoding),
      });
      batches.set(entry.assetId, batch);
      offset += entry.registerCount;
    }

    for (const [assetId, writes] of batches) {
      const result = this.#engine.runtime.setMembersAtomic(assetId, writes);
      if (!result.success) {
        const [only, ...rest] = writes;
        this.#rejectedWrites.record(
          only && rest.length === 0 ? `${assetId}.${only.member}` : assetId,
          `${result.message} ${result.fix}`,
        );
        return result.reason === "type-mismatch" || result.reason === "out-of-range"
          ? MODBUS_EXCEPTION.ILLEGAL_DATA_VALUE
          : MODBUS_EXCEPTION.ILLEGAL_DATA_ADDRESS;
      }
    }
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Internal: shutdown
  // -------------------------------------------------------------------------

  async #performStop(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#registerMap = null;
    this.#pendingSnapshot = null;
    this.#drainPromise = null;
    this.#rejectedWrites.dispose();

    if (server) {
      try {
        await server.stop();
      } catch (error) {
        this.#bus?.emit("engine:error", {
          error: error instanceof Error ? error : new Error(String(error)),
          context: "modbus:stop",
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Internal: guards
  // -------------------------------------------------------------------------

  #throwIfStopped(): void {
    if (this.#state !== "starting") {
      throw new ProtocolAdapterError(
        "modbus",
        "Adapter was stopped during startup.",
        "This is expected if stop() was called concurrently.",
      );
    }
  }
}
