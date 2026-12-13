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
  test("the booth weighs 16 portions of 25 kg across its dispense cycle, through a stop", async () => {
    const rig = await boot(5);
    const booth = "dispensing-booth-01";
    const peaks: number[] = [];
    let above = false;
    let stoppedAt = -1;
    let frozen = { position: -1, done: -1 };
    let length = 0;
    let finished = false;
    let publicDone = 0;
    let publicPercent = 0;
    for (let step = 0; step < 1800 && !finished; step++) {
      rig.tick();
      publicDone = Math.max(publicDone, rig.num(booth, "portions_done"));
      publicPercent = Math.max(publicPercent, rig.num(booth, "kit_progress"));
      const progress = rig.num(booth, "cycle_progress");
      length = Math.max(length, rig.num(booth, "cycle_length_s"));
      // the model samples the previous substep, so skip the hand-over tick
      if (progress > 0.01 && progress < 0.99)
        expect(rig.num(booth, "kit_position")).toBeCloseTo(progress, 1);
      const weight = rig.num(booth, "scale_net_weight");
      if (weight > 24 && !above) peaks.push(step);
      above = weight > 24;
      if (stoppedAt < 0 && progress > 0.4) {
        stoppedAt = step;
        rig.engine.runtime.setMemberValue(rig.id(booth), "run_command", false);
        frozen = { position: progress, done: rig.num(booth, "portions_done") };
      }
      if (stoppedAt >= 0 && step < stoppedAt + 60) {
        expect(rig.num(booth, "kit_position")).toBeCloseTo(frozen.position, 2);
        expect(rig.num(booth, "portions_done")).toBe(frozen.done);
      }
      if (step === stoppedAt + 60)
        rig.engine.runtime.setMemberValue(rig.id(booth), "run_command", true);
      finished = rig.num(booth, "good_count") >= 400;
    }
    expect(finished).toBe(true);
    // 3 % cycle variation stretches the cycle; the nominal 6,600 s plus the 300 s stop is the floor
    expect(length).toBeGreaterThanOrEqual(6600);
    expect(peaks.length).toBe(16);
    const gaps = peaks.slice(1).map((p, i) => p - (peaks[i] ?? 0));
    expect(Math.max(...gaps)).toBeGreaterThan(Math.min(...gaps));
    // the last portion is published as weighed before the line hands the kit over
    expect(publicDone).toBe(16);
    expect(publicPercent).toBe(100);
  });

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

  test("each mixer charges over the first share of its 7,000 s batch and still holds it at hand-over", async () => {
    const rig = await boot(10);
    const mixer = "planetary-mixer-01";
    let chargedAt = -1;
    let phaseSix = -1;
    let length = 0;
    let weightAtEnd = 0;
    for (let step = 0; step < 900; step++) {
      rig.tick();
      const progress = rig.num(mixer, "cycle_progress");
      if (progress > 0) {
        length = Math.max(length, rig.num(mixer, "cycle_length_s"));
        if (chargedAt < 0 && rig.num(mixer, "batch_weight") > 395) chargedAt = progress;
        if (phaseSix < 0 && rig.num(mixer, "batch_phase") === 6) phaseSix = progress;
        weightAtEnd = rig.num(mixer, "batch_weight");
      }
    }
    expect(length).toBeGreaterThanOrEqual(7000);
    expect(length).toBeLessThan(7500);
    // charge completes at 300 of the 3900 s recipe frame, transfer starts at 3600 of it, whatever the
    // real batch length
    expect(chargedAt).toBeGreaterThan(0.07);
    expect(chargedAt).toBeLessThan(0.09);
    expect(phaseSix).toBeGreaterThan(0.92);
    expect(phaseSix).toBeLessThan(0.935);
    expect(weightAtEnd).toBeGreaterThan(395);
  });

  test("the cutter ends ten 427.5 m rolls per rack, holding the roll through a mid-roll stop", async () => {
    const rig = await boot(5);
    const cutter = "die-cutter-01";
    const lotAt = () => String(rig.value(cutter, "lot_id"));
    rig.tick(20);
    const lot = lotAt();
    let last = rig.num(cutter, "web_on_roll_m");
    let unwound = 0;
    let splices = 0;
    let stopped = 0;
    let heldAt = -1;
    let after = 0;
    for (let step = 0; step < 1500 && after < 3; step++) {
      rig.tick();
      // the model reads the previous substep: three more ticks carry the last roll end
      if (lotAt() !== lot) after++;
      const web = rig.num(cutter, "web_on_roll_m");
      if (web < last - 100) splices++;
      else unwound += Math.max(0, web - last);
      last = web;
      if (stopped === 0 && rig.num(cutter, "cycle_progress") > 0.43) {
        rig.engine.runtime.setMemberValue(rig.id(cutter), "run_command", false);
        stopped = 1;
        heldAt = web;
      } else if (stopped > 0 && stopped < 60) {
        stopped++;
        expect(Math.abs(web - heldAt)).toBeLessThan(2);
        if (stopped === 60) rig.engine.runtime.setMemberValue(rig.id(cutter), "run_command", true);
      }
    }
    expect(heldAt).toBeGreaterThan(0);
    expect(lotAt()).not.toBe(lot);
    // nine roll ends inside the rack, the tenth with the rack's last patch
    expect(splices).toBe(10);
    expect(unwound).toBeGreaterThan(9 * 427.5 * 0.97);
    expect(unwound).toBeLessThan(10 * 427.5 * 1.01);
  });
});
