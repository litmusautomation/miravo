import { createHash } from "node:crypto";
import { join } from "node:path";
import { resolveMiravoHome } from "@miravo/core";
import type {
  AdapterMetrics,
  AssetGraphSnapshot,
  MemberScalar,
  MemberWriteResult,
  ProtocolAdapter,
  ProtocolConfig,
} from "@miravo/shared";
import { DEFAULT_S7_PORT, ProtocolAdapterError, RejectedWriteLog } from "@miravo/shared";
import { z } from "zod";
import { decode, encode, STRING_MAX_LENGTH } from "./encoding.ts";
import { isSerialHistory } from "./layout.ts";
import { type S7DataBlock, S7MappingStore } from "./mapping.ts";
import { NativeS7Server } from "./native.ts";

export interface S7AdapterBus {
  emit(type: "engine:error", event: { readonly error: Error; readonly context: string }): void;
  emit(type: "engine:warn", event: { readonly message: string; readonly context: string }): void;
}
export interface S7WriteTarget {
  readonly graph: { snapshot(): AssetGraphSnapshot };
  readonly runtime: {
    setMembersAtomic(
      assetId: string,
      writes: readonly Readonly<{ member: string; value: MemberScalar }>[],
    ): MemberWriteResult;
  };
}
export interface S7AdapterOptions {
  readonly stateDirectory?: string;
}

const ConfigSchema = z.object({
  host: z.string().default("127.0.0.1"),
  port: z.number().int().min(0).max(65535).default(DEFAULT_S7_PORT),
  mappingId: z.string().min(1),
});

/** Classic S7 DB access; no symbolic/optimized DBs or S7CommPlus. */
export class S7Adapter implements ProtocolAdapter {
  readonly name = "s7";
  readonly #bus: S7AdapterBus | undefined;
  readonly #engine: S7WriteTarget | undefined;
  readonly #options: S7AdapterOptions;
  #server: NativeS7Server | undefined;
  #store: S7MappingStore | undefined;
  #blocks = new Map<number, S7DataBlock>();
  #buffers = new Map<number, Buffer>();
  #signature = "";
  #mappingId = "";
  #port: number | undefined;
  #healthy = false;
  #attempted = 0;
  #published = 0;
  #filtered = 0;
  #errors = 0;
  #reads = 0;
  #writes = 0;
  #lastPublishMs = 0;
  readonly #rejections: RejectedWriteLog;

  constructor(bus?: S7AdapterBus, engine?: S7WriteTarget, options: S7AdapterOptions = {}) {
    this.#bus = bus;
    this.#engine = engine;
    this.#options = options;
    this.#rejections = new RejectedWriteLog({
      adapter: "S7",
      warn: (message) => this.#bus?.emit("engine:warn", { message, context: "s7:write-rejected" }),
    });
  }

  async start(config: ProtocolConfig, startup?: { readonly deadlineMs: number }): Promise<void> {
    if (this.#server)
      throw new ProtocolAdapterError(
        "s7",
        "S7 adapter is already running.",
        "Call stop() before restarting.",
      );
    let store: S7MappingStore | undefined;
    let server: NativeS7Server | undefined;
    try {
      const parsed = ConfigSchema.parse(config);
      const id = createHash("sha256").update(parsed.mappingId).digest("hex");
      store = new S7MappingStore(
        join(
          this.#options.stateDirectory ?? join(resolveMiravoHome(), "protocol-state", "s7"),
          `${id}.sqlite`,
        ),
      );
      this.#publish(this.#engine?.graph.snapshot() ?? { assets: new Map() }, store);
      server = new NativeS7Server();
      server.start(
        { ...parsed, ...(startup ? { deadlineMs: startup.deadlineMs } : {}) },
        {
          read: (db, offset, size) => this.#read(db, offset, size),
          write: (db, offset, data, bit) => this.#write(db, offset, data, bit),
        },
      );
      this.#store = store;
      this.#server = server;
      this.#mappingId = parsed.mappingId;
      this.#port = server.port;
      this.#attempted =
        this.#published =
        this.#filtered =
        this.#errors =
        this.#reads =
        this.#writes =
          0;
      this.#rejections.reset();
    } catch (error) {
      server?.stop();
      store?.close();
      this.#blocks.clear();
      this.#buffers.clear();
      this.#signature = "";
      this.#healthy = false;
      const wrapped = new ProtocolAdapterError(
        "s7",
        `Cannot start S7: ${error instanceof Error ? error.message : String(error)}`,
        "Check the S7 port, native bridge installation and writable protocol-state directory; retain mapping files when restoring factories.",
      );
      this.#errors++;
      this.#bus?.emit("engine:error", { error: wrapped, context: "s7:start" });
      throw wrapped;
    }
  }

  async stop(): Promise<void> {
    this.#server?.stop();
    this.#server = undefined;
    this.#store?.close();
    this.#store = undefined;
    this.#blocks.clear();
    this.#buffers.clear();
    this.#signature = "";
    this.#port = undefined;
    this.#healthy = false;
    this.#rejections.dispose();
  }

  async onTick(graph: AssetGraphSnapshot): Promise<void> {
    if (!this.#server || !this.#store) return;
    const start = performance.now();
    try {
      this.#publish(graph, this.#store);
    } catch (error) {
      this.#blocks.clear();
      this.#buffers.clear();
      this.#signature = "";
      this.#healthy = false;
      this.#errors++;
      this.#bus?.emit("engine:error", {
        error: error instanceof Error ? error : new Error(String(error)),
        context: "s7:tick",
      });
      throw error;
    } finally {
      this.#lastPublishMs = performance.now() - start;
    }
  }

  #publish(graph: AssetGraphSnapshot, store: S7MappingStore): void {
    const signature = JSON.stringify(
      [...graph.assets]
        .filter(([, n]) => !n.protocolScope || n.protocolScope.includes("s7"))
        .map(([id, n]) => [
          id,
          [...n.memberDefs].map(([name, d]) => [
            name,
            d.dataType,
            d.access,
            isSerialHistory(name, d),
          ]),
        ]),
    );
    if (signature !== this.#signature) {
      const blocks = store.allocate(graph);
      this.#blocks = new Map(blocks.map((block) => [block.dbNumber, block]));
      this.#buffers.clear();
      this.#signature = signature;
    }
    for (const block of this.#blocks.values()) {
      const buffer = Buffer.alloc(block.byteLength);
      for (const member of block.members) {
        this.#attempted++;
        const value = graph.assets.get(block.assetId)?.members.get(member.memberName);
        if (!value || member.access === "write") {
          this.#filtered++;
          continue;
        }
        encode(member.dataType, value.value).copy(buffer, member.byteOffset);
      }
      if (this.#buffers.get(block.dbNumber)?.equals(buffer)) this.#filtered++;
      else this.#published++;
      this.#buffers.set(block.dbNumber, buffer);
    }
    this.#healthy = true;
  }

  get port(): number | undefined {
    return this.#port;
  }

  getMetrics(): AdapterMetrics {
    return {
      connected: !!this.#server && this.#healthy,
      messagesAttempted: this.#attempted,
      messagesPublished: this.#published,
      messagesFiltered: this.#filtered,
      errorsCount: this.#errors,
      rejectedWrites: this.#rejections.total,
      lastPublishMs: this.#lastPublishMs,
      clients: {
        active: this.#server?.getClientCount() ?? 0,
        reads: this.#reads,
        writes: this.#writes,
      },
    };
  }

  introspect(): Record<string, unknown> {
    return {
      mappingId: this.#mappingId,
      stringMaxLength: STRING_MAX_LENGTH,
      dataBlocks: [...this.#blocks.values()],
    };
  }

  #read(db: number, offset: number, size: number): Uint8Array | undefined {
    const buffer = this.#buffers.get(db);
    const block = this.#blocks.get(db);
    if (
      !buffer ||
      !block ||
      offset < 0 ||
      size < 1 ||
      offset + size > buffer.length ||
      (block.reserved &&
        offset < block.reserved.offset + block.reserved.length &&
        offset + size > block.reserved.offset) ||
      block.members.some(
        (m) =>
          m.access === "write" &&
          offset < m.byteOffset + m.byteLength &&
          offset + size > m.byteOffset,
      )
    )
      return undefined;
    this.#reads++;
    return buffer.subarray(offset, offset + size);
  }

  #write(db: number, offset: number, data: Uint8Array, bit?: number): boolean {
    const block = this.#blocks.get(db);
    const buffer = this.#buffers.get(db);
    const target = `DB${db} byte ${offset}`;
    const reject = (reason: string): false => {
      this.#rejections.record(target, reason);
      return false;
    };
    if (!this.#server || !block || !buffer || !this.#engine || data.length === 0)
      return reject(
        "No writable mapped member. Enable runtime write-back and use the address export.",
      );
    const bytes = Buffer.from(data);
    const writes: Array<{ member: string; value: MemberScalar }> = [];
    let cursor = offset;
    try {
      while (cursor < offset + bytes.length) {
        const member = block.members.find((m) => m.byteOffset === cursor);
        if (
          !member ||
          member.access === "read" ||
          cursor + member.byteLength > offset + bytes.length ||
          (bit !== undefined && (bit !== 0 || member.dataType !== "Boolean" || bytes.length !== 1))
        )
          return reject(
            "Write must cover complete writable scalars; only bit 0 is mapped for BOOL. Use exported addresses.",
          );
        writes.push({
          member: member.memberName,
          value: decode(
            member.dataType,
            bytes.subarray(cursor - offset, cursor - offset + member.byteLength),
          ),
        });
        cursor += member.byteLength;
      }
      const result = this.#engine.runtime.setMembersAtomic(block.assetId, writes);
      if (!result.success) return reject(`${result.message} ${result.fix}`);
      bytes.copy(buffer, offset);
      this.#writes++;
      return true;
    } catch (error) {
      return reject(error instanceof Error ? error.message : String(error));
    }
  }
}
