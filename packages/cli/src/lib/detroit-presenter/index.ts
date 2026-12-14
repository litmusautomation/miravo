import type { Engine } from "@miravo/core";
import { z } from "zod";
import { PresenterAudit } from "./audit.ts";
import { DetroitPlant } from "./plant.ts";

const identity = { runId: z.uuid(), requestId: z.uuid() };
const bound = { ...identity, sessionId: z.uuid() };
const modes = z.enum(["guided", "free", "unattended"]);
const drills = z.enum(["air", "mqtt", "cooling"]);
const schema = z.discriminatedUnion("action", [
  z.strictObject({ ...identity, action: z.literal("start"), mode: modes, drill: drills }),
  z.strictObject({ ...bound, action: z.enum(["trigger", "cancel", "restore"]) }),
  z.strictObject({
    ...bound,
    action: z.literal("approve"),
    proposalId: z.uuid(),
    asset: z.literal("compressor-001"),
  }),
]);
export type PresenterCommand = z.infer<typeof schema>;
export type Drill = z.infer<typeof drills>;
export type Mode = z.infer<typeof modes>;
export interface PresenterSession {
  runId: string;
  sessionId: string;
  operator: string;
  mode: Mode;
  drill: Drill;
  phase: "normal" | "active" | "recovering" | "complete" | "cancelled" | "expired" | "interrupted";
  startedAt: number;
  expiresAt: number;
  triggeredAt: number | null;
  restoredAt: number | null;
  proposalId: string | null;
  approvalExpiresAt: number | null;
  service: "proposed" | "acknowledged" | "verified" | "cancelled" | null;
  pressureBar: number | null;
  baselineBar: number | null;
  reason: string;
}
interface Options {
  engine: Engine;
  runId: string;
  path: string;
  now?: () => number;
  monotonic?: () => number;
  /** Pause only this run's MQTT publication. Return a scoped, idempotent release. */
  mqtt?: () => () => void;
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
  private save(s: PresenterSession, reason: string) {
    s.reason = reason;
    this.audit.record(this.now(), s);
  }
  private effect(s: PresenterSession, next: PresenterSession, apply: () => void) {
    this.audit.effect(this.now(), next, apply);
    Object.assign(s, next);
  }
  private end(
    s: PresenterSession,
    phase: "cancelled" | "expired" | "interrupted",
    reason: string,
    commanded = false,
  ) {
    const next: PresenterSession = { ...s, phase, reason };
    if (next.service === "proposed" || next.service === "acknowledged") next.service = "cancelled";
    if (this.plant.owned()) next.restoredAt = this.now();
    if (commanded) return this.effect(s, next, () => this.plant.restore());
    this.plant.restore();
    Object.assign(s, next);
    this.audit.record(this.now(), s);
  }
  private trigger(s: PresenterSession) {
    if (s.phase !== "normal")
      throw new Error("Start a new session before triggering another drill.");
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
      throw new Error("Only an active presenter-owned drill can be restored.");
    if (s.drill !== "mqtt" && !this.disrupted)
      return this.end(
        s,
        "interrupted",
        "Drill removed before any utility loss was observed. Recovery cannot be verified.",
        true,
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
    this.effect(s, next, () => this.plant.restore());
  }
  private apply(operator: string, c: PresenterCommand) {
    if (this.rollback)
      throw new Error("Clock moved backwards. Check the system time and reopen the presenter.");
    if (c.runId !== this.options.runId || !this.plant.current())
      throw new Error("Refresh the Detroit run and check simulation speed is 1×.");
    const s = this.session;
    if (c.action === "start") {
      if (s && open(s))
        throw new Error("Finish or cancel the current session before starting another.");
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
        reason: "",
      };
      this.save(next, "Observe normal production and fresh readings before triggering the drill.");
      this.session = next;
      return next;
    }
    if (!s || !open(s) || s.sessionId !== c.sessionId || s.operator !== operator)
      throw new Error("Use the current session and its original operator.");
    switch (c.action) {
      case "cancel":
        this.end(
          s,
          "cancelled",
          "Session cancelled. Check utility and output recovery independently.",
          true,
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
          s.mode === "unattended" ||
          s.service !== "proposed" ||
          s.proposalId !== c.proposalId ||
          s.approvalExpiresAt === null ||
          this.now() >= s.approvalExpiresAt ||
          (this.plant.pressure() ?? Infinity) >= 6 ||
          this.rollback
        )
          throw new Error("Approve only a current low-pressure proposal with fresh evidence.");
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
    const c = schema.parse(input);
    this.tick();
    if (!this.audit.settled && c.action !== "cancel")
      throw new Error("Audit update pending. Check storage before sending another action.");
    this.busy = true;
    try {
      this.audit.request(this.now(), operator, c);
      try {
        return this.view(this.apply(operator, c));
      } catch (error) {
        this.audit.rejected(this.now(), operator, c);
        throw error;
      }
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
      return this.end(s, "interrupted", "Run, clock or template changed. Reopen the presenter.");
    s.pressureBar = this.plant.pressure();
    if (now >= s.expiresAt)
      return this.end(s, "expired", "Session expired. Recovery is not verified.");
    if (s.phase === "normal" && s.mode === "unattended" && now >= s.startedAt + 10_000) {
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
      if (!this.plant.owned())
        return this.end(
          s,
          "interrupted",
          "Fault ended outside this session. Check current equipment state.",
        );
      if (!this.disrupted && this.plant.disrupted(s.drill)) {
        this.disrupted = true;
        if (s.drill === "cooling" || s.mode === "unattended")
          this.save(
            s,
            s.drill === "cooling"
              ? "Chiller permit lost. Check supply temperature and flow."
              : "Header pressure below 6 bar. Check downstream stations.",
          );
      }
      if (s.mode === "unattended" && s.triggeredAt !== null && now >= s.triggeredAt + 90_000)
        return this.restore(s);
      if (s.drill === "air" && s.mode !== "unattended") {
        if (s.service === null && s.pressureBar !== null && s.pressureBar < 6) {
          s.proposalId = crypto.randomUUID();
          s.approvalExpiresAt = Math.min(now + 60_000, s.expiresAt);
          s.service = "proposed";
          this.save(
            s,
            "Header pressure below 6 bar. Review evidence before approving simulated compressor leak repair.",
          );
        } else if (
          s.service === "proposed" &&
          s.approvalExpiresAt !== null &&
          (now >= s.approvalExpiresAt || s.pressureBar === null || s.pressureBar >= 6)
        ) {
          s.service = "cancelled";
          this.save(s, "Approval expired or evidence changed. End the drill without service.");
        }
      }
    }
    if (s.phase === "recovering" && this.plant.recovered(s.drill)) {
      s.phase = "complete";
      if (s.service === "acknowledged") s.service = "verified";
      this.save(
        s,
        `Utility restored and good part ${this.plant.packedSerial} packed after press handoff. Verify Edge separately.`,
      );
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
