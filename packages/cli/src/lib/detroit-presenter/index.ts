import type { Engine } from "@miravo/core";
import {
  type DetroitPresenterCommand,
  DetroitPresenterCommandSchema,
  type DetroitPresenterState,
} from "@miravo/shared";
import { z } from "zod";
import { PresenterAudit } from "./audit.ts";
import { PresenterConflict } from "./conflict.ts";
import { DetroitPlant } from "./plant.ts";

export type PresenterCommand = DetroitPresenterCommand;
export type PresenterSession = NonNullable<DetroitPresenterState["session"]>;
export type Drill = PresenterSession["drill"];

interface Options {
  engine: Engine;
  runId: string;
  path: string;
  now?: () => number;
  monotonic?: () => number;
  /** Pause only this run's MQTT publication. Return a scoped, idempotent release. */
  mqtt?: () => () => void;
  mqttAvailable?: () => boolean;
}
function open(s: PresenterSession) {
  return s.phase === "normal" || s.phase === "active" || s.phase === "recovering";
}
const owners = new WeakSet<Engine>();

/** One presenter per engine. Drive tick every second, even without connected viewers. */
export class DetroitPresenter {
  private readonly audit: PresenterAudit;
  private readonly plant: DetroitPlant;
  private readonly now: () => number;
  private session: PresenterSession | null = null;
  private closed = false;
  private busy = false;
  private disrupted = false;
  private rollback = false;
  constructor(private readonly options: Options) {
    z.uuid().parse(options.runId);
    if (owners.has(options.engine))
      throw new Error("Close the current presenter before opening another for this engine.");
    const wall = options.now ?? Date.now;
    const monotonic = options.monotonic ?? (() => performance.now());
    let previous = wall();
    let origin = previous - monotonic();
    this.now = () => {
      const current = wall();
      const elapsed = monotonic();
      if (current < previous) this.rollback = true;
      previous = current;
      origin = Math.max(origin, current - elapsed);
      return Math.floor(origin + elapsed);
    };
    this.audit = new PresenterAudit(options.path);
    this.plant = new DetroitPlant(options.engine, options.runId, this.now, options.mqtt);
    try {
      const prior = this.audit.latest(this.now());
      if (prior && open(prior))
        this.end(
          prior,
          "interrupted",
          "Presenter restarted; prior ownership cannot be verified. Inspect the simulator before retrying.",
        );
      if (prior?.runId === options.runId) this.session = prior;
      owners.add(options.engine);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private save(s: PresenterSession, next: PresenterSession) {
    this.audit.record(this.now(), next);
    Object.assign(s, next);
  }
  private effect(s: PresenterSession, next: PresenterSession, apply: () => void) {
    this.audit.effect(this.now(), next, apply);
    Object.assign(s, next);
  }
  private end(s: PresenterSession, phase: "cancelled" | "expired" | "interrupted", reason: string) {
    const next: PresenterSession = { ...s, phase, reason };
    if (next.service === "proposed" || next.service === "acknowledged") next.service = "cancelled";
    if (this.plant.owned()) next.restoredAt = this.now();
    this.plant.restore();
    this.save(s, next);
  }
  private trigger(s: PresenterSession) {
    if (s.phase !== "normal")
      throw new PresenterConflict("Start a new session before triggering another drill.");
    this.effect(
      s,
      {
        ...s,
        phase: "active",
        triggeredAt: this.now(),
        baselineBar: this.plant.pressure(),
        reason: "Drill active. Compare simulator readings with independent Edge observations.",
      },
      () => this.plant.trigger(s.drill),
    );
    this.disrupted = false;
  }
  private restore(s: PresenterSession, approved = false) {
    if (s.phase !== "active" || !this.plant.owned())
      throw new PresenterConflict("Only an active presenter-owned drill can be restored.");
    if (s.drill !== "mqtt" && !this.disrupted)
      return this.end(
        s,
        "interrupted",
        "Drill removed before any utility loss was observed. Recovery cannot be verified.",
      );
    const next: PresenterSession = {
      ...s,
      restoredAt: this.now(),
      phase: s.drill === "mqtt" ? "complete" : "recovering",
    };
    if (next.service === "proposed") next.service = approved ? "acknowledged" : "cancelled";
    next.reason =
      s.drill === "mqtt"
        ? "Publication hold released. Check fresh MQTT deliveries separately; recovery is unverified."
        : approved
          ? "Approved simulated leak repair applied. Waiting for pressure and good output."
          : "Drill removed. Waiting for healthy utility readings and good output.";
    if (s.mode === "unattended") {
      this.plant.restore();
      this.save(s, next);
    } else this.effect(s, next, () => this.plant.restore());
  }
  private apply(operator: string, c: PresenterCommand) {
    if (this.rollback)
      throw new PresenterConflict(
        "Clock moved backwards. Check the system time and reopen the presenter.",
      );
    if (c.runId !== this.options.runId || !this.plant.current())
      throw new PresenterConflict(
        "Resume the current Detroit run at 1× and refresh the presenter.",
      );
    const s = this.session;
    if (c.action === "start") {
      if (s && open(s))
        throw new PresenterConflict(
          "Finish or cancel the current session before starting another.",
        );
      if (c.drill === "mqtt" && this.options.mqttAvailable?.() === false)
        throw new PresenterConflict(
          "Wait for the Detroit MQTT adapter to connect before starting a drill.",
        );
      this.plant.ready(c.drill);
      const startedAt = this.now();
      const next: PresenterSession = {
        runId: c.runId,
        sessionId: crypto.randomUUID(),
        operator,
        mode: c.mode,
        drill: c.drill,
        phase: "normal",
        startedAt,
        expiresAt: startedAt + 300_000,
        triggeredAt: null,
        restoredAt: null,
        proposalId: null,
        approvalExpiresAt: null,
        service: null,
        pressureBar: this.plant.pressure(),
        baselineBar: this.plant.pressure(),
        reason: "Observe normal production and fresh readings before triggering the drill.",
      };
      this.audit.record(startedAt, next);
      this.session = next;
      return next;
    }
    if (!s || !open(s) || s.sessionId !== c.sessionId || s.operator !== operator)
      throw new PresenterConflict("Use the current session and its original operator.");
    if (s.mode === "unattended" && c.action !== "cancel")
      throw new PresenterConflict("Only cancellation is available during an unattended drill.");
    switch (c.action) {
      case "cancel":
        this.end(
          s,
          "cancelled",
          "Session cancelled. Check utility and output recovery independently.",
        );
        break;
      case "trigger":
        this.trigger(s);
        break;
      case "restore":
        this.restore(s);
        break;
      case "approve":
        if (
          s.drill !== "air" ||
          s.service !== "proposed" ||
          s.proposalId !== c.proposalId ||
          s.approvalExpiresAt === null ||
          this.now() >= s.approvalExpiresAt ||
          (this.plant.pressure() ?? Infinity) >= 6 ||
          this.rollback
        )
          throw new PresenterConflict(
            "Approve only a current low-pressure proposal with fresh evidence.",
          );
        this.restore(s, true);
        break;
    }
    return s;
  }
  command(operator: string, input: unknown): PresenterSession {
    z.string()
      .min(1)
      .max(128)
      .regex(/^\S(?:.*\S)?$/)
      .parse(operator);
    const c = DetroitPresenterCommandSchema.parse(input);
    try {
      this.tick();
      if (!this.audit.settled && c.action !== "cancel")
        throw new PresenterConflict(
          "Audit update pending. Check storage before sending another action.",
        );
      this.audit.request(this.now(), operator, c);
    } catch (error) {
      const s = this.session;
      if (
        !(error instanceof PresenterConflict) &&
        !this.busy &&
        !this.closed &&
        c.action === "cancel" &&
        s &&
        open(s) &&
        s.runId === c.runId &&
        s.sessionId === c.sessionId &&
        s.operator === operator
      )
        this.plant.restore();
      throw error;
    }
    this.busy = true;
    try {
      return this.view(this.apply(operator, c));
    } catch (error) {
      if (error instanceof PresenterConflict) this.audit.rejected(this.now(), operator, c);
      throw error;
    } finally {
      this.busy = false;
    }
  }
  private view(s: PresenterSession) {
    return this.audit.settled
      ? { ...s }
      : { ...s, reason: `${s.reason} Audit update pending; check storage.` };
  }
  status() {
    this.tick();
    return this.session ? this.view(this.session) : null;
  }
  tick() {
    if (this.closed || this.busy)
      throw new Error("Wait for an available presenter before retrying.");
    this.busy = true;
    try {
      this.audit.flush();
      this.advance();
    } finally {
      this.busy = false;
    }
  }
  private advance() {
    const s = this.session;
    if (!s || !open(s)) return;
    const now = this.now();
    if (this.rollback) {
      s.pressureBar = null;
      return this.end(
        s,
        "interrupted",
        "Clock moved backwards. Check the system time and reopen the presenter.",
      );
    }
    if (!this.plant.current() || now < s.startedAt)
      return this.end(
        s,
        "interrupted",
        this.options.engine.scheduler.isPaused()
          ? "Simulation paused. Resume production and start a new drill."
          : "Run, speed, clock or template changed. Reopen the presenter.",
      );
    s.pressureBar = this.plant.pressure();
    if (now >= s.expiresAt)
      return this.end(s, "expired", "Session expired. Recovery is not verified.");
    if (
      s.phase === "normal" &&
      this.audit.settled &&
      s.mode === "unattended" &&
      now >= s.startedAt + 10_000
    ) {
      try {
        this.trigger(s);
      } catch {
        return this.end(
          s,
          "interrupted",
          "Could not start unattended drill. Check utility readiness.",
        );
      }
    }
    if (s.phase === "active") {
      if (s.drill === "mqtt" && this.options.mqttAvailable?.() === false)
        return this.end(
          s,
          "interrupted",
          "MQTT adapter changed or disconnected. Check fresh delivery before retrying.",
        );
      if (!this.plant.owned())
        return this.end(
          s,
          "interrupted",
          "Fault ended outside this session. Check current equipment state.",
        );
      const releaseDue =
        s.mode === "unattended" && s.triggeredAt !== null && now >= s.triggeredAt + 90_000;
      if (!this.audit.settled) {
        if (releaseDue)
          this.end(s, "interrupted", "Drill released with an unresolved audit. Check storage.");
        return;
      }
      if (
        !this.disrupted &&
        this.plant.disrupted(s.drill) &&
        (s.drill === "cooling" || s.mode === "unattended")
      ) {
        this.save(s, {
          ...s,
          reason:
            s.drill === "cooling"
              ? "Chiller permit lost. Check supply temperature and flow."
              : "Header pressure below 6 bar. Check downstream stations.",
        });
        this.disrupted = true;
      }
      if (releaseDue) return this.restore(s);
      if (s.drill === "air" && s.mode !== "unattended") {
        if (s.service === null && s.pressureBar !== null && s.pressureBar < 6) {
          this.save(s, {
            ...s,
            proposalId: crypto.randomUUID(),
            approvalExpiresAt: Math.min(now + 60_000, s.expiresAt),
            service: "proposed",
            reason:
              "Header pressure below 6 bar. Review evidence before approving simulated compressor leak repair.",
          });
          this.disrupted = true;
        } else if (
          s.service === "proposed" &&
          s.approvalExpiresAt !== null &&
          (now >= s.approvalExpiresAt || s.pressureBar === null || s.pressureBar >= 6)
        ) {
          this.save(s, {
            ...s,
            service: "cancelled",
            reason: "Approval expired or evidence changed. End the drill without service.",
          });
        }
      }
    }
    if (s.phase === "recovering" && this.audit.settled && this.plant.recovered(s.drill)) {
      this.save(s, {
        ...s,
        phase: "complete",
        service: s.service === "acknowledged" ? "verified" : s.service,
        reason: `Utility restored. Good part ${this.plant.packedSerial} processed after recovery and packed. Verify Edge separately.`,
      });
    }
  }
  close() {
    if (this.closed) return;
    if (this.busy) throw new Error("Wait for the current presenter command before closing.");
    this.closed = true;
    try {
      if (this.session && open(this.session))
        this.end(
          this.session,
          "interrupted",
          "Presenter closed. Verify production before restarting.",
        );
    } finally {
      this.plant.close();
      this.audit.close();
      owners.delete(this.options.engine);
    }
  }
}
