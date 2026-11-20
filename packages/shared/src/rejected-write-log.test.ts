import { describe, expect, test } from "bun:test";
import { RejectedWriteLog } from "./rejected-write-log.ts";

function createLog(windowMs = 20) {
  const lines: string[] = [];
  const log = new RejectedWriteLog({ adapter: "OPC UA", warn: (m) => lines.push(m), windowMs });
  return { log, lines };
}

describe("RejectedWriteLog", () => {
  test("logs the first rejection per target, folds repeats into one summary per window", async () => {
    const { log, lines } = createLog();

    for (let i = 0; i < 200; i++) log.record("pump-001.setpoint", "value 1000 is outside [0, 10]");
    log.record("pump-001.speed", "not writable");

    expect(log.total).toBe(201);
    expect(lines).toEqual([
      "OPC UA: rejected write to pump-001.setpoint: value 1000 is outside [0, 10]",
      "OPC UA: rejected write to pump-001.speed: not writable",
    ]);

    await Bun.sleep(60);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(
      "OPC UA: 199 more rejected writes to pump-001.setpoint in the last 0.02 s",
    );
  });

  test("dispose flushes pending summaries and reset clears counts", () => {
    const { log, lines } = createLog(60_000);

    log.record("a.b", "bad");
    log.record("a.b", "bad");
    log.dispose();
    expect(lines.at(-1)).toBe("OPC UA: 1 more rejected writes to a.b in the last 60 s");

    log.reset();
    expect(log.total).toBe(0);
    log.record("a.b", "bad");
    expect(lines.at(-1)).toBe("OPC UA: rejected write to a.b: bad");
  });
});
