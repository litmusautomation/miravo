import { expect, test } from "bun:test";
import { bootKestrel } from "../kestrel-rig.ts";

const HOUR = 3600;

test("Kestrel scraps gel after four hours at a stopped coater, before it can enter curing", async () => {
  const rig = await bootKestrel({ multiplier: 1 });
  try {
    const { runtime } = rig.engine;
    const coater = "slot-die-coater-01";
    runtime.setMemberValue(rig.id("die-cutter-01"), "run_command", false);
    const scrap = () => rig.num(coater, "scrap_count");
    const stoppedAt = 3 * HOUR;
    runtime.lines.step(stoppedAt, stoppedAt, []);
    expect(scrap()).toBe(0);
    runtime.setMemberValue(rig.id(coater), "run_command", false);
    let now = stoppedAt;
    while (now < stoppedAt + 9 * HOUR && scrap() === 0) {
      now += 60;
      runtime.lines.step(60, now, []);
    }
    expect(scrap()).toBe(1);
    const lot = runtime.lines.flowLots("patch").find((l) => l.stages.get("coat")?.expired);
    const arrived = lot?.stages.get("mix")?.firstOut;
    if (!lot || arrived === undefined)
      throw new Error("Expected an expired gel batch from mixing.");
    expect(arrived).toBeGreaterThan(stoppedAt - 4 * HOUR);
    expect(now - arrived).toBeGreaterThanOrEqual(4 * HOUR);
    expect(now - arrived).toBeLessThan(4 * HOUR + 120);
    expect(lot.stages.get("coat")).toMatchObject({ expired: 400, scrapExpired: 1, taken: 0 });
    expect(lot.stages.get("cure-b")?.firstIn).toBeUndefined();
  } finally {
    await rig.close();
  }
});
