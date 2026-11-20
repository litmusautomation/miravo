import { beforeEach, describe, expect, test } from "bun:test";
import type { EventBus } from "./event-bus.ts";
import { createEventBus } from "./event-bus.ts";
import { EventLog } from "./event-log.ts";

describe("EventLog", () => {
  let bus: EventBus;
  let log: EventLog;

  beforeEach(() => {
    bus = createEventBus();
    log = new EventLog(bus, { capacity: 100 });
  });

  test("should start empty", () => {
    expect(log.size).toBe(0);
    const result = log.getEvents();
    expect(result.events).toHaveLength(0);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeNull();
  });

  test("retains the latest monotonic IDs when the log reaches capacity", () => {
    const smallLog = new EventLog(bus, { capacity: 3 });

    bus.emit("fault:triggered", { assetId: "a", fault: "f1", effects: {} });
    bus.emit("fault:triggered", { assetId: "b", fault: "f2", effects: {} });
    bus.emit("fault:triggered", { assetId: "c", fault: "f3", effects: {} });
    bus.emit("fault:triggered", { assetId: "d", fault: "f4", effects: {} });

    expect(smallLog.size).toBe(3);
    const result = smallLog.getEvents();
    expect(result.events.map((e) => e.id)).toEqual([4, 3, 2]);
  });

  test("should filter by assetId", () => {
    bus.emit("fault:triggered", { assetId: "pump-001", fault: "f1", effects: {} });
    bus.emit("fault:triggered", { assetId: "pump-002", fault: "f2", effects: {} });
    bus.emit("fault:triggered", { assetId: "pump-001", fault: "f3", effects: {} });

    const result = log.getEvents({ assetId: "pump-001" });
    expect(result.events).toEqual([
      expect.objectContaining({ type: "fault:triggered", assetId: "pump-001", fault: "f3" }),
      expect.objectContaining({ type: "fault:triggered", assetId: "pump-001", fault: "f1" }),
    ]);
  });

  test("should paginate with limit and cursor", () => {
    for (let i = 0; i < 10; i++) {
      bus.emit("fault:triggered", { assetId: `inst-${i}`, fault: "f", effects: {} });
    }

    const page1 = log.getEvents({ limit: 3 });
    expect(page1.events).toHaveLength(3);
    expect(page1.hasMore).toBe(true);
    expect(page1.events[0]?.id).toBe(10);
    expect(page1.events[2]?.id).toBe(8);
    expect(page1.nextCursor).toBe(8);

    expect(page1.nextCursor).not.toBeNull();
    const page2 = log.getEvents({
      limit: 3,
      ...(page1.nextCursor != null ? { cursor: page1.nextCursor } : {}),
    });
    expect(page2.events).toHaveLength(3);
    expect(page2.events[0]?.id).toBe(7);
    expect(page2.events[2]?.id).toBe(5);
  });

  test("should report hasMore correctly with filters", () => {
    bus.emit("fault:triggered", { assetId: "a", fault: "f1", effects: {} });
    bus.emit("lifecycle:changed", { assetId: "a", from: "n", to: "d", operatingHours: 100 });
    bus.emit("fault:cleared", { assetId: "a", fault: "f1" });

    const all = log.getEvents();
    expect(all.events).toHaveLength(3);
    expect(all.hasMore).toBe(false);

    const faultsOnly = log.getEvents({ type: "fault:triggered", limit: 1 });
    expect(faultsOnly.events.map((event) => event.type)).toEqual(["fault:triggered"]);
    expect(faultsOnly.hasMore).toBe(false);

    const limited = log.getEvents({ limit: 2 });
    expect(limited.events).toHaveLength(2);
    expect(limited.hasMore).toBe(true);
  });

  test("should return null nextCursor on last page", () => {
    bus.emit("fault:triggered", { assetId: "a", fault: "f1", effects: {} });
    bus.emit("fault:triggered", { assetId: "b", fault: "f2", effects: {} });

    const result = log.getEvents({ limit: 5 });
    expect(result.events).toHaveLength(2);
    expect(result.nextCursor).toBeNull();
  });

  test("should track tick context from tick:complete events", () => {
    bus.emit("tick:complete", {
      tick: 42,
      simulationTime: 42000,
      graph: { assets: new Map() },
      delta: { memberChanged: [] },
    });

    bus.emit("fault:triggered", { assetId: "a", fault: "f1", effects: {} });

    const result = log.getEvents();
    expect(result.events[0]?.tick).toBe(42);
    expect(result.events[0]?.simulationTime).toBe(42000);
  });

  test("close() removes the tick listener as well as domain subscriptions", () => {
    const before = bus.all.get("tick:complete")?.length ?? 0;

    log.close();

    const after = bus.all.get("tick:complete")?.length ?? 0;
    expect(after).toBe(before - 1);
    bus.emit("fault:triggered", { assetId: "a", fault: "f1", effects: {} });
    expect(log.getEvents().events).toEqual([]);
  });
});
