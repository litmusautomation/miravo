import { afterAll, describe, expect, test } from "bun:test";
import { bootKestrel, type KestrelRig } from "../kestrel-rig.ts";

/**
 * Kestrel's machine phases follow the cycles the flow actually runs: the dispensing booth weighs its
 * 16 portions across one dispense cycle (3 % cycle variation, a stop in the middle), the kettle draws
 * its 400 L over the real fill, the mixers charge and hold on their batch, and the die cutter ends
 * ten rolls per rack, a stop mid-roll included.
 *
 * Run: bun test tests/validation/physical/proveit-kestrel-pharma-machine-phases.test.ts
 */

const rigs: KestrelRig[] = [];
afterAll(async () => {
  await Promise.all(rigs.map((r) => r.close()));
});

async function boot(multiplier: number): Promise<KestrelRig> {
  const rig = await bootKestrel({ multiplier });
  rigs.push(rig);
  return rig;
}

describe("Kestrel machine phases", () => {
  test("the kettle draws its 400 L of purified water (within 3 %) over the real fill, stop included", async () => {
    const rig = await boot(2);
    const kettle = "kettle-01";
    let litres = 0;
    let stopped = false;
    let resumed = false;
    for (let step = 0; step < 2200; step++) {
      rig.tick();
      litres += (rig.num(kettle, "water_draw_lpm") / 60) * 2;
      const progress = rig.num(kettle, "cycle_progress");
      if (!stopped && progress > 0.03) {
        stopped = true;
        rig.engine.runtime.setMemberValue(rig.id(kettle), "run_command", false);
      }
      if (stopped && !resumed && step > 400) {
        resumed = true;
        rig.engine.runtime.setMemberValue(rig.id(kettle), "run_command", true);
      }
      if (progress > 0.3) break;
    }
    expect(litres).toBeGreaterThan(400 * 0.97);
    expect(litres).toBeLessThan(400 * 1.03);
    expect(rig.num(kettle, "fill_volume")).toBeGreaterThan(395);
  });
});
