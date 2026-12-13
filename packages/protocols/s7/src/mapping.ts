import { Database } from "bun:sqlite";
import { closeSync, fsyncSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type { AssetGraphSnapshot, MemberAccess, MemberDataType } from "@miravo/shared";
import { byteLength } from "./encoding.ts";
import { compareS7Ids, formatS7Address, isSerialHistory, nextS7Offset } from "./layout.ts";

export interface S7Member {
  readonly memberName: string;
  readonly dataType: MemberDataType;
  readonly access: MemberAccess;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly address: string;
}
export interface S7DataBlock {
  readonly dbNumber: number;
  readonly assetId: string;
  readonly byteLength: number;
  readonly members: readonly S7Member[];
  readonly reserved?: { readonly offset: number; readonly length: number } | undefined;
}

const TABLES = new Map([
  [
    "assets",
    "CREATE TABLE assets (asset TEXT PRIMARY KEY, db INTEGER NOT NULL UNIQUE CHECK(db BETWEEN 1 AND 65535))",
  ],
  [
    "members",
    "CREATE TABLE members (asset TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, offset INTEGER NOT NULL, length INTEGER NOT NULL, PRIMARY KEY(asset,name,type), UNIQUE(asset,offset), CHECK(offset >= 0 AND length > 0 AND offset + length <= 65536))",
  ],
]);
const INVALID_LEDGER =
  "S7 allocation ledger is incomplete or corrupt. Restore its backup, or choose a new factory name/mappingId and reconfigure clients; existing addresses cannot be safely regenerated.";

/** Durable address ownership; deleted assets and members leave permanent tombstones. */
export class S7MappingStore {
  readonly #db: Database;

  constructor(path: string) {
    const firstCreated = mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (firstCreated) {
      let directory = dirname(path);
      while (true) {
        syncDirectory(directory);
        if (directory === dirname(firstCreated)) break;
        directory = dirname(directory);
      }
    }
    let created = false;
    try {
      const descriptor = openSync(path, "wx", 0o600);
      closeSync(descriptor);
      created = true;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    this.#db = new Database(path, { create: false, strict: true });
    try {
      this.#db.exec("PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL;");
      if (created) {
        this.#db
          .transaction(() => {
            for (const sql of TABLES.values()) this.#db.exec(sql);
            this.#db.exec("PRAGMA user_version=1;");
          })
          .immediate();
      }
      this.#validate();
      this.#db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
      syncDirectory(dirname(path));
    } catch (error) {
      this.#db.close();
      throw new Error(INVALID_LEDGER, { cause: error });
    }
  }

  #validate(): void {
    const version = this.#db
      .query<{ user_version: number }, []>("PRAGMA user_version")
      .get()?.user_version;
    if (version !== 1) throw new Error(INVALID_LEDGER);
    const integrity = this.#db
      .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
      .all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok")
      throw new Error(INVALID_LEDGER);
    for (const [name, expected] of TABLES) {
      const actual = this.#db
        .query<{ sql: string }, [string]>(
          "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
        )
        .get(name)?.sql;
      if (actual?.replace(/\s+/g, " ").trim() !== expected) throw new Error(INVALID_LEDGER);
    }
    const invalid = this.#db
      .query(`SELECT 1 FROM assets WHERE typeof(asset) != 'text' OR typeof(db) != 'integer'
      UNION ALL SELECT 1 FROM members m WHERE typeof(m.asset) != 'text' OR typeof(m.name) != 'text'
      OR typeof(m.offset) != 'integer' OR typeof(m.length) != 'integer'
      OR NOT EXISTS (SELECT 1 FROM assets a WHERE a.asset=m.asset)
      OR m.length != CASE m.type WHEN 'Boolean' THEN 1 WHEN 'UInt16' THEN 2 WHEN 'Int32' THEN 4 WHEN 'UInt32' THEN 4 WHEN 'Float' THEN 4 WHEN 'Double' THEN 8 WHEN 'String' THEN 256 ELSE -1 END
      UNION ALL SELECT 1 FROM (SELECT offset, MAX(offset+length) OVER (PARTITION BY asset ORDER BY offset ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prior_end FROM members)
      WHERE offset < prior_end LIMIT 1`)
      .get();
    if (invalid) throw new Error(INVALID_LEDGER);
  }

  allocate(graph: AssetGraphSnapshot): S7DataBlock[] {
    return this.#db
      .transaction(() => {
        const blocks: S7DataBlock[] = [];
        for (const [assetId, node] of [...graph.assets].sort(([a], [b]) => compareS7Ids(a, b))) {
          if (node.protocolScope && !node.protocolScope.includes("s7")) continue;
          let asset = this.#db
            .query<{ db: number }, [string]>("SELECT db FROM assets WHERE asset=?")
            .get(assetId);
          if (!asset) {
            const next =
              this.#db
                .query<{ next: number }, []>("SELECT COALESCE(MAX(db),0)+1 AS next FROM assets")
                .get()?.next ?? 1;
            if (next > 65535)
              throw new Error(
                "S7 DB address space exhausted. Choose a new mappingId and reconfigure clients.",
              );
            this.#db.query("INSERT INTO assets(asset,db) VALUES (?,?)").run(assetId, next);
            asset = { db: next };
          }
          const members: S7Member[] = [];
          let reserved: S7DataBlock["reserved"];
          for (const [memberName, def] of [...node.memberDefs].sort(([a], [b]) =>
            compareS7Ids(a, b),
          )) {
            let allocation = this.#db
              .query<{ offset: number; length: number }, [string, string, string]>(
                "SELECT offset,length FROM members WHERE asset=? AND name=? AND type=?",
              )
              .get(assetId, memberName, def.dataType);
            if (!allocation) {
              const end =
                this.#db
                  .query<{ end: number }, [string]>(
                    "SELECT COALESCE(MAX(offset+length),0) AS end FROM members WHERE asset=?",
                  )
                  .get(assetId)?.end ?? 0;
              const offset = nextS7Offset(end);
              const length = byteLength(def.dataType);
              if (offset + length > 65536)
                throw new Error(
                  `S7 DB${asset.db} is full. Reduce the model or use a new mappingId and reconfigure clients.`,
                );
              this.#db
                .query("INSERT INTO members(asset,name,type,offset,length) VALUES (?,?,?,?,?)")
                .run(assetId, memberName, def.dataType, offset, length);
              allocation = { offset, length };
            }
            if (allocation.length !== byteLength(def.dataType))
              throw new Error(
                "S7 persisted mapping has incompatible scalar lengths. Restore its original version or choose a new mappingId.",
              );
            if (isSerialHistory(memberName, def)) {
              reserved = allocation;
              continue;
            }
            members.push({
              memberName,
              dataType: def.dataType,
              access: def.access,
              byteOffset: allocation.offset,
              byteLength: allocation.length,
              address: formatS7Address(asset.db, def.dataType, allocation.offset),
            });
          }
          blocks.push({
            dbNumber: asset.db,
            assetId,
            members,
            reserved,
            byteLength: Math.max(0, ...members.map((m) => m.byteOffset + m.byteLength)),
          });
        }
        return blocks;
      })
      .immediate();
  }

  close(): void {
    this.#db.close();
  }
}

function syncDirectory(path: string): void {
  // SQLite flushes commits on Windows; opening directories is unsupported there.
  if (process.platform === "win32") return;
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}
