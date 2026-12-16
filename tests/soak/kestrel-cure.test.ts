import { afterAll, describe, expect, test } from "bun:test";
import { bootKestrel, type KestrelRig } from "../validation/kestrel-rig.ts";

/**
 * Cure control on the built-in Kestrel plant through the production scheduler: a simulated month
 * with no manual fault flags fewer than 2 % of lots, and a heater failure that outlasts the band
 * flags the lots in that room and no others, then the room recovers.
 *
 * Run: bun test tests/soak/kestrel-cure.test.ts --timeout 1800000
 */

const DAY = 24 * 3600;

const rigs: KestrelRig[] = [];
afterAll(async () => {
  await Promise.all(rigs.map((r) => r.close()));
});

async function boot(multiplier: number): Promise<KestrelRig> {
  const rig = await bootKestrel({ multiplier });
  rigs.push(rig);
  return rig;
}

describe("Kestrel cure control", () => {
  test("over a simulated month with no manual fault, fewer than 2 % of lots are flagged for a cure excursion", async () => {
    const started = performance.now();
    const step = 600;
    const rig = await boot(step);
    rig.tick((30 * DAY) / step);
    const lots = rig.engine.runtime.lines.flowLots("patch");
    expect(lots.length).toBeGreaterThan(200);
    const exposed = lots.filter((lot) =>
      ["cure-b", "cure-a"].some((id) => lot.stages.get(id)?.firstIn !== undefined),
    );
    const flagged = lots.filter((lot) => lot.flagged).length;
    expect(exposed.length).toBeGreaterThan(150);
    expect(flagged / exposed.length).toBeLessThan(0.02);
    console.log(`Kestrel cure control flagged ${flagged} of ${exposed.length} exposed lots`);
    expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
    console.log(
      `kestrel-cure: 30 days at ${step} s in ${((performance.now() - started) / 1000).toFixed(1)} s`,
    );
  });

  test("a heater failure that outlasts the band flags the lots in that room and no others, and the room recovers", async () => {
    const rig = await boot(60);
    rig.tick(60);
    const room = "curing-room-b-01";
    expect(rig.num(room, "lots_flagged")).toBe(0);
    rig.engine.runtime.triggerFault(rig.id(room), "heater_failure");
    let alarmed = false;
    for (let h = 0; h < 4; h++) {
      rig.tick(60);
      alarmed ||= rig.value(room, "excursion_alarm") === true;
    }
    expect(alarmed).toBe(true);
    expect(rig.num(room, "lots_flagged")).toBeGreaterThanOrEqual(23);
    expect(rig.num("curing-room-a-01", "lots_flagged")).toBe(0);
    expect(rig.value(room, "cure_in_control")).toBe(false);
    const flagged = rig.engine.runtime.lines.flowLots("patch").filter((l) => l.flagged);
    expect(flagged.length).toBe(rig.num(room, "lots_flagged"));
    rig.tick(60 * 2);
    expect(rig.value(room, "cure_in_control")).toBe(true);
  });
});
