import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PresenterCommand, PresenterSession } from "./index.ts";

export class PresenterAudit {
  private readonly db: Database;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    try {
      chmodSync(path, 0o600);
      this.db.exec(`
        PRAGMA locking_mode=EXCLUSIVE;
        PRAGMA synchronous=FULL;
        BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS presenter_audit (
          sequence INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, run_id TEXT NOT NULL,
          operator TEXT NOT NULL, session_id TEXT, event TEXT NOT NULL,
          request_id TEXT COLLATE NOCASE UNIQUE, command TEXT, snapshot TEXT
        );
        COMMIT;
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  latest(): PresenterSession | null {
    const row = this.db
      .query<{ snapshot: string }, []>(
        "SELECT snapshot FROM presenter_audit WHERE snapshot IS NOT NULL ORDER BY sequence DESC LIMIT 1",
      )
      .get();
    return row ? JSON.parse(row.snapshot) : null;
  }
  request(at: number, operator: string, command: PresenterCommand) {
    const result = this.db
      .query(`INSERT INTO presenter_audit(at_ms,run_id,operator,session_id,event,request_id,command)
        VALUES(?,?,?,?,'requested',?,?) ON CONFLICT(request_id) DO NOTHING`)
      .run(
        at,
        command.runId,
        operator,
        command.action === "start" ? null : command.sessionId,
        command.requestId,
        JSON.stringify(command),
      );
    if (!result.changes) {
      this.rejected(at, operator, command);
      throw new Error("Duplicate request. Refresh the session before sending another command.");
    }
  }
  rejected(at: number, operator: string, command: PresenterCommand) {
    this.db
      .query(
        `INSERT INTO presenter_audit(at_ms,run_id,operator,session_id,event,command) VALUES(?,?,?,?,'rejected',?)`,
      )
      .run(
        at,
        command.runId,
        operator,
        command.action === "start" ? null : command.sessionId,
        JSON.stringify(command),
      );
  }
  record(at: number, session: PresenterSession) {
    this.db
      .query(
        `INSERT INTO presenter_audit(at_ms,run_id,operator,session_id,event,snapshot) VALUES(?,?,?,?,?,?)`,
      )
      .run(
        at,
        session.runId,
        session.operator,
        session.sessionId,
        session.phase,
        JSON.stringify(session),
      );
  }
  close() {
    this.db.close();
  }
}
