import { Database } from "bun:sqlite";
import { closeSync, fsyncSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveMiravoHome } from "@miravo/core";

function syncDirectory(path: string): void {
  // SQLite flushes commits on Windows; Node cannot fsync Windows directories.
  if (process.platform === "win32") return;
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Reserve before CONNECT: a crash may skip a value, but must not reuse one. */
export function reserveBdSeq(groupId: string, edgeNodeId: string, directory?: string): number {
  const stateDirectory = directory ?? join(resolveMiravoHome(), "protocol-state");
  let database: Database | undefined;
  try {
    const firstCreated = mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
    if (firstCreated) {
      let current = stateDirectory;
      while (true) {
        syncDirectory(current);
        if (current === dirname(firstCreated)) break;
        current = dirname(current);
      }
    }
    database = new Database(join(stateDirectory, "sparkplug.sqlite"), {
      create: true,
      strict: true,
    });
    database.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;");
    database.exec(`CREATE TABLE IF NOT EXISTS connection_counters (
      group_id TEXT NOT NULL,
      edge_node_id TEXT NOT NULL,
      bd_seq INTEGER NOT NULL CHECK (typeof(bd_seq) = 'integer' AND bd_seq BETWEEN 0 AND 255),
      PRIMARY KEY (group_id, edge_node_id)
    )`);
    const connection = database;
    const reserve = connection.transaction(() => {
      const row = connection
        .query<{ bd_seq: number }, [string, string]>(
          "SELECT bd_seq FROM connection_counters WHERE group_id = ? AND edge_node_id = ?",
        )
        .get(groupId, edgeNodeId);
      if (row && (!Number.isInteger(row.bd_seq) || row.bd_seq < 0 || row.bd_seq > 255)) {
        throw new Error("Invalid stored bdSeq");
      }
      const next = row ? (row.bd_seq + 1) % 256 : 0;
      connection
        .query(
          "INSERT INTO connection_counters (group_id, edge_node_id, bd_seq) VALUES (?, ?, ?) ON CONFLICT(group_id, edge_node_id) DO UPDATE SET bd_seq = excluded.bd_seq",
        )
        .run(groupId, edgeNodeId, next);
      return next;
    });
    const next = reserve.immediate();
    syncDirectory(stateDirectory);
    return next;
  } catch (cause) {
    throw new Error(
      "Cannot reserve Sparkplug bdSeq. Check the protocol-state directory's permissions and disk health; before restoring a backup, stop all publishers for this Group/Node and confirm the broker has ended their sessions and delivered or discarded pending Wills.",
      { cause },
    );
  } finally {
    database?.close();
  }
}
