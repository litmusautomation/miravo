import { Database } from "bun:sqlite";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { PresenterConflict } from "./conflict.ts";
import type { PresenterCommand, PresenterSession } from "./index.ts";

export class PresenterAudit {
  private readonly db: Database;
  private readonly pending = new Map<number | bigint, string>();
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, "a", 0o600));
    chmodSync(path, 0o600);
    this.db = new Database(path, { readwrite: true, strict: true });
    try {
      this.db.exec(`
        PRAGMA locking_mode=EXCLUSIVE;
        PRAGMA synchronous=FULL;
        BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS presenter_audit (
          sequence INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, run_id TEXT NOT NULL,
          operator TEXT NOT NULL, session_id TEXT, event TEXT NOT NULL,
          request_id TEXT COLLATE NOCASE UNIQUE, command TEXT, snapshot TEXT
        );
        UPDATE presenter_audit SET event='unknown' WHERE event='pending';
        COMMIT;
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  latest(at: number): PresenterSession | null {
    const row = this.db
      .query<{ snapshot: string; unresolved: number }, []>(
        `SELECT latest.snapshot, EXISTS(
          SELECT 1 FROM presenter_audit WHERE session_id=latest.session_id AND event='unknown'
        ) AS unresolved FROM presenter_audit latest
        WHERE latest.snapshot IS NOT NULL AND latest.event!='failed'
        ORDER BY latest.sequence DESC LIMIT 1`,
      )
      .get();
    if (!row) return null;
    const session: PresenterSession = JSON.parse(row.snapshot);
    if (row.unresolved) {
      session.phase = "interrupted";
      session.restoredAt = null;
      if (session.service) session.service = "cancelled";
      session.reason =
        "Action outcome unknown after restart. Inspect the simulator; do not replay the command.";
      if (JSON.stringify(session) !== row.snapshot) this.record(at, session);
    }
    return session;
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
      throw new PresenterConflict(
        "Duplicate request. Refresh the session before sending another command.",
      );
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
  effect(at: number, session: PresenterSession, apply: () => void) {
    const id = this.record(at, session, "pending");
    try {
      apply();
    } catch (error) {
      this.pending.set(id, "failed");
      this.flush();
      throw error;
    }
    this.pending.set(id, session.phase);
    this.flush();
  }
  get settled() {
    return this.pending.size === 0;
  }
  flush() {
    for (const [id, event] of this.pending) {
      try {
        const result = this.db
          .query("UPDATE presenter_audit SET event=? WHERE sequence=? AND event='pending'")
          .run(event, id);
        if (!result.changes) return;
        this.pending.delete(id);
      } catch {
        return;
      }
    }
  }
  record(at: number, session: PresenterSession, event: string = session.phase) {
    const result = this.db
      .query(
        `INSERT INTO presenter_audit(at_ms,run_id,operator,session_id,event,snapshot) VALUES(?,?,?,?,?,?)`,
      )
      .run(at, session.runId, session.operator, session.sessionId, event, JSON.stringify(session));
    if (!result.changes)
      throw new Error("Audit snapshot was not written. Check the presenter database.");
    return result.lastInsertRowid;
  }
  close() {
    this.flush();
    this.db.close();
  }
}
