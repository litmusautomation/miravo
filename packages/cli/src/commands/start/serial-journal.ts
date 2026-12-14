import { Database } from "bun:sqlite";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import type { EventBus, MiravoEvents } from "@miravo/core";
import { orderGate } from "./order-release.ts";

function journalError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(
    `Serial journal failed: ${detail}. Check MIRAVO_SERIAL_JOURNAL, free space and write access. Reconcile the last recorded sequence before restarting.`,
  );
}

export function openSerialJournal(
  path: string,
  bus: EventBus,
  onFailure: (error: Error) => void,
  releasePath?: string,
): () => void {
  if (!isAbsolute(path))
    throw new Error("Set MIRAVO_SERIAL_JOURNAL to an absolute SQLite file path.");
  let database: Database | undefined;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, "a", 0o600));
    const db = new Database(path, { readwrite: true, strict: true });
    database = db;
    db.exec(`
      PRAGMA busy_timeout = 2000;
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      PRAGMA max_page_count = 1048576;
      CREATE TABLE IF NOT EXISTS completions (
        sequence INTEGER PRIMARY KEY,
        version INTEGER NOT NULL CHECK(version = 1),
        recordedAt TEXT NOT NULL,
        simulationSeconds REAL NOT NULL,
        flow TEXT NOT NULL,
        runId TEXT NOT NULL,
        serialId TEXT NOT NULL,
        serialSeq INTEGER NOT NULL,
        station TEXT NOT NULL,
        disposition TEXT NOT NULL,
        lotId TEXT NOT NULL,
        lotSeq INTEGER NOT NULL,
        productCode TEXT NOT NULL,
        productId INTEGER NOT NULL,
        history TEXT NOT NULL,
        UNIQUE(runId, serialId, station)
      ) STRICT;
    `);
    const insert = db.prepare(`INSERT INTO completions (
      version, recordedAt, simulationSeconds, flow, runId, serialId, serialSeq,
      station, disposition, lotId, lotSeq, productCode, productId, history
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    function guarded<T>(write: (event: T) => void) {
      return (event: T) => {
        try {
          write(event);
        } catch (error) {
          const failure = journalError(error);
          onFailure(failure);
          throw failure;
        }
      };
    }
    const gate = releasePath === undefined ? undefined : orderGate(db, releasePath);
    const append = guarded((event: MiravoEvents["flow:serial"]) => {
      const step = event.history.at(-1);
      if (!step) throw new Error("Missing completion history");
      insert.run(
        gate?.timestamp() ?? new Date().toISOString(),
        step.handedOff ?? step.finished,
        event.flow,
        event.runId,
        event.serialId,
        event.serialSeq,
        event.station,
        event.disposition,
        event.lotId,
        event.lotSeq,
        event.productCode,
        event.productId,
        JSON.stringify(event.history),
      );
    });
    let unsubscribe: (() => void) | undefined;
    if (gate) {
      const request = guarded(gate.ensureRequest);
      const check = guarded(gate.check);
      const commit = guarded(gate.commit);
      bus.on("flow:run", request);
      bus.on("flow:lot", check);
      bus.on("flow:admitted", commit);
      unsubscribe = () => {
        bus.off("flow:run", request);
        bus.off("flow:lot", check);
        bus.off("flow:admitted", commit);
      };
    }
    bus.on("flow:serial", append);
    return () => {
      unsubscribe?.();
      bus.off("flow:serial", append);
      insert.finalize();
      db.close();
    };
  } catch (error) {
    database?.close();
    throw journalError(error);
  }
}
