import { afterEach, expect, test } from "bun:test";
import { disposePlant, plant, start } from "./presenter-fixture.ts";

afterEach(disposePlant);

test("a blocked press handoff cannot verify air recovery for work finished before the leak", async () => {
  const { engine, advance, manager, send } = await plant();
  const belt = "acme-detroit-conveyor-inspect";
  expect(engine.runtime.setMemberValue(belt, "run_command", false)).toBe(true);
  advance(500);
  const before = engine.scheduler.getSimulationTime();
  const { sessionId } = send(start);
  send({ action: "trigger", sessionId });
  advance(25);
  send({ action: "restore", sessionId });
  advance(10);
  expect(manager.status()?.pressureBar).toBeGreaterThan(6.5);
  const restored = engine.scheduler.getSimulationTime();
  let blockedPack = false;
  engine.bus.on("flow:serial", (part) => {
    if (part.station !== "acme-detroit-robot-pack" || part.disposition !== "good") return;
    const press = part.history.find((step) => step.station === "acme-detroit-press-op40");
    if (press && press.finished < before && (press.handedOff ?? 0) > restored) blockedPack = true;
  });
  expect(engine.runtime.setMemberValue(belt, "run_command", true)).toBe(true);
  advance(180);
  expect(blockedPack).toBe(true);
  expect(manager.status()?.phase).toBe("recovering");
});

test.each([false, true])(
  "cooling needs proven flow and a newly machined good pack (pump stopped: %s)",
  async (stopPump) => {
    const { engine, advance, manager, send } = await plant();
    advance(2140);
    const chiller = engine.graph.getNode("acme-detroit-chiller-001");
    const { sessionId } = send({ ...start, drill: "cooling" });
    send({ action: "trigger", sessionId });
    if (stopPump)
      expect(engine.runtime.setMemberValue("acme-detroit-pump-coolant", "run_command", false)).toBe(
        true,
      );
    advance(10);
    send({ action: "restore", sessionId });
    const restored = engine.scheduler.getSimulationTime();
    let freshSerial: string | undefined;
    engine.bus.on("flow:serial", (part) => {
      if (
        part.station === "acme-detroit-robot-pack" &&
        part.disposition === "good" &&
        (part.history[0]?.started ?? 0) > restored
      )
        freshSerial ??= part.serialId;
    });
    advance(150);
    expect(chiller?.members.get("cooling_permit")?.value).toBe(1);
    expect(chiller?.members.get("flow_proven")?.value).toBe(stopPump ? 0 : 1);
    expect(manager.status()?.phase).toBe("recovering");
    advance(135);
    expect(freshSerial).toBeString();
    expect(manager.status()?.phase).toBe(stopPump ? "recovering" : "complete");
    if (!stopPump) expect(manager.status()?.reason).toContain(String(freshSerial));
  },
  15_000,
);
