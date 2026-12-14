import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { withEnvVar } from "../../commands/cli-test-setup.ts";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../commands/start/template-loader.ts";
import { DetroitPresenter } from "./index.ts";
import { openDetroitPresenter } from "./runtime.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
});
const air = "acme-detroit-compressor-001";
const start = { action: "start", mode: "free", drill: "air" };
async function warmPlant(persist = false) {
  const home = await mkdtemp(join(tmpdir(), "miravo-presenter-"));
  const boot = async () => {
    const engine = createEngine({
      factoryName: "presenter",
      seed: 20261015,
      tickIntervalMs: 1000,
      persistence: { enabled: persist, stateDir: home },
    });
    const catalog = new ContentCatalog({ cwd: import.meta.dir, miravoHome: home });
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    const templatePath = resolve(
      import.meta.dir,
      "../../../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
    );
    if (!persist) await engine.start();
    const result = await engine.execute({ type: "loadTemplate", templatePath });
    if (!result.success) throw new Error(result.error);
    if (persist) await engine.start();
    return engine;
  };
  const engine = await boot();
  for (let i = 0; i < 250; i++) engine.scheduler.tick();
  const runId = String(engine.graph.getNode("acme-detroit-cnc-op10")?.members.get("run_id")?.value);
  cleanup.push(async () => {
    await engine.stop();
    await rm(home, { recursive: true, force: true });
  });
  return { engine, boot, runId, home };
}

async function plant(mqtt?: () => () => void, persist = false) {
  const { engine, boot, runId, home } = await warmPlant(persist);
  let time = Date.now();
  let elapsed = 0;
  function move(wallMs: number, elapsedMs: number) {
    time += wallMs;
    elapsed += elapsedMs;
  }
  const options = {
    engine,
    runId,
    path: join(home, "presenter.db"),
    now: () => time,
    monotonic: () => elapsed,
    ...(mqtt && { mqtt }),
  };
  const manager = new DetroitPresenter(options);
  cleanup.unshift(() => manager.close());
  function advance(seconds: number, simulate = true) {
    for (let i = 0; i < seconds; i++) {
      move(1000, 1000);
      if (simulate) {
        engine.scheduler.tick();
        manager.tick();
      }
    }
  }
  function send(data: object, operator = "sam") {
    return manager.command(operator, { runId, requestId: crypto.randomUUID(), ...data });
  }
  return { options, manager, send, advance, engine, boot, move };
}

test("air service needs measured loss, then pressure and new good output before verification", async () => {
  const { send, advance, manager, engine } = await plant();
  const { sessionId } = send({ action: "start", mode: "guided", drill: "air" });
  expect(send({ action: "trigger", sessionId }).proposalId).toBeNull();
  advance(35);
  const active = manager.status();
  expect(active?.pressureBar).toBeLessThan(6);
  expect(active?.service).toBe("proposed");
  const approval = {
    action: "approve",
    sessionId,
    proposalId: active?.proposalId,
    asset: "compressor-001",
  };
  expect(() => send(approval, "another")).toThrow("operator");
  expect(() => send({ ...approval, proposalId: crypto.randomUUID() })).toThrow("proposal");
  expect(() => send({ ...approval, asset: "pump-coolant" })).toThrow();
  expect(send(approval)).toMatchObject({ phase: "recovering", service: "acknowledged" });
  expect(engine.graph.getNode("acme-detroit-compressor-001")?.activeFaults.has("valve_leak")).toBe(
    false,
  );
  expect(() => send(approval)).toThrow();
  advance(5);
  expect(manager.status()?.phase).toBe("recovering");
  advance(220);
  expect(manager.status()).toMatchObject({ phase: "complete", service: "verified" });
});

async function activeDrill() {
  const { engine, runId, home } = await warmPlant();
  const presenter = await withEnvVar("MIRAVO_HOME", home, () =>
    openDetroitPresenter(engine, runId, () => null),
  );
  if (!presenter) throw new Error("Expected the Detroit presenter to be enabled");
  cleanup.unshift(presenter.close);
  const send = (data: object) =>
    presenter.state("sam", { runId, requestId: crypto.randomUUID(), ...data }).session;
  const sessionId = send(start)?.sessionId;
  send({ action: "trigger", sessionId });
  return { engine, presenter, sessionId, send };
}

test.each([
  ["speed change", { type: "setSpeed", multiplier: 2 }, { type: "setSpeed", multiplier: 1 }],
  ["pause", { type: "pause" }, { type: "resume" }],
] as const)(
  "a %s releases the drill before the next tick even if reversed before polling",
  async (_, change, reverse) => {
    const { engine, presenter, sessionId } = await activeDrill();
    const faults = engine.graph.getNode(air)?.activeFaults;
    expect(faults?.has("valve_leak")).toBe(true);
    await engine.execute(change);
    expect(faults?.has("valve_leak")).toBe(false);
    if (change.type === "setSpeed") engine.scheduler.tick();
    await engine.execute(reverse);
    expect(presenter.state("sam")).toMatchObject({
      ownsSession: true,
      session: { sessionId, phase: "interrupted" },
    });
  },
);

test("accelerated output cannot verify a repair after speed returns to 1×", async () => {
  const { engine, presenter, sessionId, send } = await activeDrill();
  const { scheduler } = engine;
  for (let i = 0; i < 35; i++) scheduler.tick();
  const proposalId = presenter.state("sam").session?.proposalId;
  send({ action: "approve", sessionId, proposalId, asset: "compressor-001" });
  for (let i = 0; i < 40; i++) scheduler.tick();
  expect(presenter.state("sam").session).toMatchObject({
    phase: "recovering",
    service: "acknowledged",
  });
  scheduler.setTimeMultiplier(2);
  for (let i = 0; i < 100; i++) scheduler.tick();
  scheduler.setTimeMultiplier(1);
  expect(presenter.state("sam").session).toMatchObject({
    phase: "interrupted",
    service: "cancelled",
  });
});

test("only the current run, original operator and session may apply a bounded command once", async () => {
  const { manager, send, options, engine } = await plant();
  expect(() => new DetroitPresenter(options)).toThrow("current presenter");
  expect(() => send({ ...start, runId: crypto.randomUUID() })).toThrow("run");
  expect(() => send({ ...start, fault: "bearing_seizure" })).toThrow();
  const requestId = crypto.randomUUID();
  const { sessionId } = send({ ...start, requestId });
  expect(() => send(start, "competing")).toThrow("current session");
  expect(() => send({ action: "trigger", sessionId: crypto.randomUUID() })).toThrow("session");
  const trigger = { action: "trigger", sessionId };
  expect(() => send(trigger, "other")).toThrow("operator");
  expect(engine.graph.getNode(air)?.activeFaults.size).toBe(0);
  send(trigger);
  expect(() => send(trigger)).toThrow("new session");
  manager.close();
  expect(engine.graph.getNode(air)?.activeFaults.size).toBe(0);
  const next = new DetroitPresenter(options);
  try {
    expect(next.status()?.phase).toBe("interrupted");
    expect(() => next.command("sam", { ...start, requestId, runId: options.runId })).toThrow(
      "Duplicate request",
    );
  } finally {
    next.close();
  }
  using db = new Database(options.path, { readonly: true });
  expect(
    db
      .query(
        "SELECT event FROM presenter_audit WHERE session_id=? AND snapshot IS NOT NULL ORDER BY sequence",
      )
      .all(sessionId),
  ).toEqual([{ event: "normal" }, { event: "active" }, { event: "interrupted" }]);
});

test.each([false, true])(
  "engine restart persists external faults but not a leased drill (same-name replacement: %s)",
  async (replacement) => {
    const { send, engine, boot } = await plant(undefined, true);
    const { sessionId } = send(start);
    send({ action: "trigger", sessionId });
    if (replacement) {
      engine.runtime.clearFault(air, "valve_leak");
      engine.runtime.triggerFault(air, "valve_leak");
    }
    engine.runtime.triggerFault(air, "bearing_wear");
    await engine.stop();
    const restored = await boot();
    try {
      const faults = restored.graph.getNode(air)?.activeFaults;
      expect(faults?.has("bearing_wear")).toBe(true);
      expect(faults?.has("valve_leak")).toBe(replacement);
    } finally {
      await restored.stop();
    }
  },
);

test("restart interrupts outstanding approval without clearing a later fault or replaying the request", async () => {
  const { manager, send, options, engine, advance } = await plant();
  const { sessionId } = send(start);
  send({ action: "trigger", sessionId });
  advance(30);
  const proposalId = manager.status()?.proposalId;
  expect(proposalId).toBeString();
  const path = `${options.path}.checkpoint`;
  await copyFile(options.path, path);
  manager.close();
  engine.runtime.triggerFault(air, "valve_leak");
  const restarted = new DetroitPresenter({ ...options, path });
  try {
    expect(restarted.status()).toMatchObject({ phase: "interrupted", service: "cancelled" });
    expect(() =>
      restarted.command("sam", {
        runId: options.runId,
        requestId: crypto.randomUUID(),
        sessionId,
        action: "approve",
        proposalId,
        asset: "compressor-001",
      }),
    ).toThrow("session");
    expect(engine.graph.getNode(air)?.activeFaults.has("valve_leak")).toBe(true);
  } finally {
    restarted.close();
  }
});

function failWrites(options: ConstructorParameters<typeof DetroitPresenter>[0], condition: string) {
  {
    using db = new Database(options.path);
    db.exec(
      `CREATE TRIGGER fail_audit BEFORE ${condition} BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`,
    );
  }
  return new DetroitPresenter(options);
}

test.each(["air", "mqtt", "approval"])(
  "unwritable snapshot rejects %s before changing the plant",
  async (step) => {
    let held = false;
    const { options, manager, engine } = await plant(() => {
      held = true;
      return () => {
        held = false;
      };
    });
    manager.close();
    const subject = failWrites(
      options,
      `INSERT ON presenter_audit WHEN json_extract(NEW.snapshot,'$.phase')='${step === "approval" ? "recovering" : "active"}'`,
    );
    const send = (command: object) =>
      subject.command("sam", { runId: options.runId, requestId: crypto.randomUUID(), ...command });
    try {
      const { sessionId } = send({ ...start, drill: step === "mqtt" ? "mqtt" : "air" });
      if (step === "approval") {
        send({ action: "trigger", sessionId });
        for (let i = 0; i < 35; i++) engine.scheduler.tick();
        const proposalId = subject.status()?.proposalId;
        expect(proposalId).toBeString();
        expect(() =>
          send({ action: "approve", asset: "compressor-001", sessionId, proposalId }),
        ).toThrow("audit unavailable");
        expect(engine.graph.getNode(air)?.activeFaults.has("valve_leak")).toBe(true);
        expect(subject.status()?.service).toBe("proposed");
      } else {
        expect(() => send({ action: "trigger", sessionId })).toThrow("audit unavailable");
        expect(held).toBe(false);
        expect(engine.graph.getNode(air)?.activeFaults.size).toBe(0);
        expect(subject.status()?.phase).toBe("normal");
      }
    } finally {
      subject.close();
    }
  },
);

test("applied approval with failed audit finalization stays pending, never rejected or replayed after restart", async () => {
  const { options, manager, engine } = await plant();
  manager.close();
  const subject = failWrites(
    options,
    "UPDATE OF event ON presenter_audit WHEN NEW.event='recovering'",
  );
  const send = (command: object) =>
    subject.command("sam", { runId: options.runId, requestId: crypto.randomUUID(), ...command });
  const path = `${options.path}.checkpoint`;
  const requestId = crypto.randomUUID();
  try {
    const { sessionId } = send(start);
    send({ action: "trigger", sessionId });
    for (let i = 0; i < 35; i++) engine.scheduler.tick();
    const proposalId = subject.status()?.proposalId;
    const applied = send({
      action: "approve",
      asset: "compressor-001",
      sessionId,
      proposalId,
      requestId,
    });
    expect(applied.service).toBe("acknowledged");
    expect(applied.reason).toContain("pending");
    expect(engine.graph.getNode(air)?.activeFaults.size).toBe(0);
    await copyFile(options.path, path);
  } finally {
    subject.close();
  }
  const restarted = new DetroitPresenter({ ...options, path });
  try {
    expect(restarted.status()?.phase).toBe("interrupted");
    expect(restarted.status()?.reason).toContain("unknown");
    expect(() => restarted.command("sam", { ...start, runId: options.runId, requestId })).toThrow(
      "Duplicate request",
    );
  } finally {
    restarted.close();
  }
  using db = new Database(path, { readonly: true });
  expect(
    db
      .query(
        "SELECT event FROM presenter_audit WHERE event='unknown' OR (event='rejected' AND json_extract(command,'$.action')='approve')",
      )
      .all(),
  ).toEqual([{ event: "unknown" }]);
});

test("restoring immediately cannot claim a recovery without observed loss", async () => {
  const { send } = await plant();
  const { sessionId } = send(start);
  send({ action: "trigger", sessionId });
  expect(send({ action: "restore", sessionId })).toMatchObject({
    phase: "interrupted",
    service: null,
  });
});

test("loss of UI expires the session without waiting for a simulator tick or clearing another fault", async () => {
  const { manager, send, advance, engine } = await plant();
  const { sessionId } = send(start);
  send({ action: "trigger", sessionId });
  engine.runtime.triggerFault(air, "bearing_wear");
  advance(300, false);
  manager.tick();
  expect(manager.status()?.phase).toBe("expired");
  expect([...(engine.graph.getNode(air)?.activeFaults ?? [])]).toEqual(["bearing_wear"]);
});

test("external replacement with the same name survives cancellation, and prior precursors block acquisition", async () => {
  const { send, engine, manager } = await plant();
  engine.runtime.triggerFault(air, "valve_leak", true);
  expect(() => send(start)).toThrow("precursor");
  engine.runtime.clearFault(air, "valve_leak");
  const { sessionId } = send(start);
  send({ action: "trigger", sessionId });
  engine.runtime.clearFault(air, "valve_leak");
  engine.runtime.triggerFault(air, "valve_leak");
  expect(() => send({ action: "cancel", sessionId })).toThrow("session");
  expect(manager.status()?.phase).toBe("interrupted");
  expect(engine.graph.getNode(air)?.activeFaults.has("valve_leak")).toBe(true);
});

test.each(["expired", "stale"])(
  "%s evidence cannot approve simulated service",
  async (condition) => {
    const { send, manager, advance, engine } = await plant();
    const { sessionId } = send(start);
    send({ action: "trigger", sessionId });
    advance(35);
    const proposalId = manager.status()?.proposalId;
    expect(proposalId).toBeString();
    if (condition === "expired") advance(60);
    else advance(3, false);
    expect(() =>
      send({ action: "approve", asset: "compressor-001", proposalId, sessionId }),
    ).toThrow("proposal");
    expect(manager.status()?.service).toBe("cancelled");
    expect(engine.graph.getNode(air)?.activeFaults.has("valve_leak")).toBe(true);
    expect(send({ action: "cancel", sessionId }).phase).toBe("cancelled");
    expect(engine.graph.getNode(air)?.activeFaults.size).toBe(0);
  },
);

test("backward wall time since the last sample invalidates an approval even above session start", async () => {
  const { send, advance, manager, move } = await plant();
  const { sessionId } = send(start);
  send({ action: "trigger", sessionId });
  advance(35);
  const proposalId = manager.status()?.proposalId;
  expect(proposalId).toBeString();
  move(-25000, 1000);
  expect(() =>
    send({ action: "approve", sessionId, asset: "compressor-001", proposalId }),
  ).toThrow();
  expect(manager.status()).toMatchObject({
    phase: "interrupted",
    service: "cancelled",
    pressureBar: null,
  });
});

test("monotonic time bounds evidence and session when wall time stalls", async () => {
  const { send, advance, manager, move, engine } = await plant();
  const { sessionId } = send(start);
  send({ action: "trigger", sessionId });
  advance(35);
  expect(manager.status()?.service).toBe("proposed");
  move(0, 3000);
  expect(manager.status()).toMatchObject({ service: "cancelled", pressureBar: null });
  move(0, 262000);
  expect(manager.status()?.phase).toBe("expired");
  expect(engine.graph.getNode(air)?.activeFaults.size).toBe(0);
});

test("unattended air trigger and release never authorize service", async () => {
  const { send, manager, advance } = await plant();
  send({ ...start, mode: "unattended" });
  advance(45);
  expect(manager.status()).toMatchObject({ phase: "active", service: null, proposalId: null });
  expect(manager.status()?.pressureBar).toBeLessThan(6);
  advance(55);
  expect(manager.status()).toMatchObject({ phase: "recovering", service: null });
  advance(199);
  expect(manager.status()).toMatchObject({ phase: "complete", service: null });
});

test("cooling interruption affects the chiller and cancellation restores its permit", async () => {
  const { send, engine, advance } = await plant();
  const permit = () =>
    engine.graph.getNode("acme-detroit-chiller-001")?.members.get("cooling_permit")?.value;
  const { sessionId } = send({ ...start, drill: "cooling" });
  send({ action: "trigger", sessionId });
  advance(2);
  expect(permit()).toBe(0);
  send({ action: "cancel", sessionId });
  advance(2);
  expect(permit()).toBe(1);
  expect(() => send({ ...start, drill: "mqtt" })).toThrow("scoped MQTT");
});

test("MQTT interruption releases only its publication lease and does not assert delivery", async () => {
  const leases = new Set<string>();
  const { send, engine, advance } = await plant(() => {
    leases.add("presentation");
    return () => {
      leases.delete("presentation");
    };
  });
  const { sessionId } = send({ ...start, drill: "mqtt" });
  send({ action: "trigger", sessionId });
  expect(leases.has("presentation")).toBe(true);
  const before = engine.graph.getNode("acme-detroit-robot-pack")?.members.get("good_count")?.value;
  advance(120);
  leases.add("other");
  expect(
    Number(engine.graph.getNode("acme-detroit-robot-pack")?.members.get("good_count")?.value),
  ).toBeGreaterThan(Number(before));
  expect(send({ action: "restore", sessionId }).reason).toContain("unverified");
  expect([...leases]).toEqual(["other"]);
});
