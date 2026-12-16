import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bootKestrel, type KestrelRig } from "../validation/kestrel-rig.ts";

/**
 * Machine phases follow the cycles the flow runs, in one 2.5 h run of the built-in Kestrel plant in
 * 5 s steps through the production scheduler: the dispensing booth weighs its 16 portions across a
 * dispense cycle with a stop in the middle, each mixer charges early and holds its batch to the
 * hand-over, and the die cutter ends ten rolls per rack, holding the roll through a mid-roll stop.
 *
 * Run: bun test tests/soak/kestrel-phases.test.ts --timeout 1800000
 */

const STEP = 5;
const STOP_TICKS = 60;
const BOOTH = "dispensing-booth-01";
const MIXER = "planetary-mixer-01";
const CUTTER = "die-cutter-01";

interface Booth {
  peaks: number;
  gaps: number[];
  length: number;
  doneAtPeak: number;
  percentAtPeak: number;
  finished: boolean;
  positionGap: number;
  frozenDrift: number;
}

interface Mixer {
  length: number;
  chargedAt: number;
  phaseSix: number;
  weightAtEnd: number;
}

interface Cutter {
  splices: number;
  unwound: number;
  heldDrift: number;
  stopped: boolean;
  lotChanged: boolean;
}

let rig: KestrelRig;
let booth: Booth;
let mixer: Mixer;
let cutter: Cutter;

beforeAll(async () => {
  const started = performance.now();
  rig = await bootKestrel({ multiplier: STEP });
  const runCommand = (name: string, on: boolean) =>
    rig.engine.runtime.setMemberValue(rig.id(name), "run_command", on);
  booth = {
    peaks: 0,
    gaps: [],
    length: 0,
    doneAtPeak: 0,
    percentAtPeak: 0,
    finished: false,
    positionGap: 0,
    frozenDrift: 0,
  };
  mixer = { length: 0, chargedAt: -1, phaseSix: -1, weightAtEnd: 0 };
  cutter = { splices: 0, unwound: 0, heldDrift: 0, stopped: false, lotChanged: false };
  let above = false;
  let lastPeak = -1;
  let boothStoppedAt = -1;
  let frozen = { position: -1, done: -1 };
  let cutterStoppedAt = -1;
  let heldAt = 0;
  let afterLot = 0;
  rig.tick(4);
  const cutterLot = String(rig.value(CUTTER, "lot_id"));
  let web = rig.num(CUTTER, "web_on_roll_m");
  for (let step = 0; step < 1800; step++) {
    rig.tick();
    // booth: 16 weighings of 25 kg, a stop of 60 steps at 40 % of its cycle
    if (!booth.finished) {
      booth.doneAtPeak = Math.max(booth.doneAtPeak, rig.num(BOOTH, "portions_done"));
      booth.percentAtPeak = Math.max(booth.percentAtPeak, rig.num(BOOTH, "kit_progress"));
      booth.length = Math.max(booth.length, rig.num(BOOTH, "cycle_length_s"));
      const progress = rig.num(BOOTH, "cycle_progress");
      // the model samples the previous substep, so skip the hand-over steps
      if (progress > 0.01 && progress < 0.99)
        booth.positionGap = Math.max(
          booth.positionGap,
          Math.abs(rig.num(BOOTH, "kit_position") - progress),
        );
      const weight = rig.num(BOOTH, "scale_net_weight");
      if (weight > 24 && !above) {
        booth.peaks++;
        if (lastPeak >= 0) booth.gaps.push(step - lastPeak);
        lastPeak = step;
      }
      above = weight > 24;
      if (boothStoppedAt < 0 && progress > 0.4) {
        boothStoppedAt = step;
        runCommand(BOOTH, false);
        frozen = { position: progress, done: rig.num(BOOTH, "portions_done") };
      } else if (boothStoppedAt >= 0 && step < boothStoppedAt + STOP_TICKS) {
        booth.frozenDrift = Math.max(
          booth.frozenDrift,
          Math.abs(rig.num(BOOTH, "kit_position") - frozen.position),
          Math.abs(rig.num(BOOTH, "portions_done") - frozen.done),
        );
      } else if (step === boothStoppedAt + STOP_TICKS) runCommand(BOOTH, true);
      booth.finished = rig.num(BOOTH, "good_count") >= 400;
    }
    // mixer: charge over the first share of the batch, hold the batch to the hand-over
    const mixProgress = rig.num(MIXER, "cycle_progress");
    if (mixProgress > 0) {
      mixer.length = Math.max(mixer.length, rig.num(MIXER, "cycle_length_s"));
      if (mixer.chargedAt < 0 && rig.num(MIXER, "batch_weight") > 395)
        mixer.chargedAt = mixProgress;
      if (mixer.phaseSix < 0 && rig.num(MIXER, "batch_phase") === 6) mixer.phaseSix = mixProgress;
      mixer.weightAtEnd = rig.num(MIXER, "batch_weight");
    }
    // cutter: ten roll ends a rack, the roll held through a stop of 60 steps at 43 % of the rack
    if (afterLot < 3) {
      // the model reads the previous substep: three more steps carry the last roll end
      if (String(rig.value(CUTTER, "lot_id")) !== cutterLot) {
        afterLot++;
        cutter.lotChanged = true;
      }
      const now = rig.num(CUTTER, "web_on_roll_m");
      if (now < web - 100) cutter.splices++;
      else cutter.unwound += Math.max(0, now - web);
      web = now;
      if (cutterStoppedAt < 0 && rig.num(CUTTER, "cycle_progress") > 0.43) {
        cutterStoppedAt = step;
        cutter.stopped = true;
        heldAt = now;
        runCommand(CUTTER, false);
      } else if (cutterStoppedAt >= 0 && step < cutterStoppedAt + STOP_TICKS) {
        cutter.heldDrift = Math.max(cutter.heldDrift, Math.abs(now - heldAt));
      } else if (step === cutterStoppedAt + STOP_TICKS) runCommand(CUTTER, true);
    }
  }
  console.log(
    `kestrel-phases: 2.5 h at ${STEP} s in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
});

afterAll(async () => {
  await rig?.close();
});

describe("Kestrel machine phases", () => {
  test("the booth weighs 16 portions of 25 kg across its dispense cycle, through a stop", () => {
    expect(booth.finished).toBe(true);
    // 3 % cycle variation stretches the cycle; the nominal 6,600 s plus the 300 s stop is the floor
    expect(booth.length).toBeGreaterThanOrEqual(6600);
    expect(booth.peaks).toBe(16);
    expect(Math.max(...booth.gaps)).toBeGreaterThan(Math.min(...booth.gaps));
    expect(booth.positionGap).toBeLessThan(0.05);
    expect(booth.frozenDrift).toBeLessThan(0.005);
    // the last portion is published as weighed before the line hands the kit over
    expect(booth.doneAtPeak).toBe(16);
    expect(booth.percentAtPeak).toBe(100);
  });

  test("each mixer charges over the first share of its 7,000 s batch and still holds it at hand-over", () => {
    expect(mixer.length).toBeGreaterThanOrEqual(7000);
    expect(mixer.length).toBeLessThan(7500);
    // charge completes at 300 of the 3,900 s recipe frame, transfer starts at 3,600 of it, whatever
    // the real batch length
    expect(mixer.chargedAt).toBeGreaterThan(0.07);
    expect(mixer.chargedAt).toBeLessThan(0.09);
    expect(mixer.phaseSix).toBeGreaterThan(0.92);
    expect(mixer.phaseSix).toBeLessThan(0.935);
    expect(mixer.weightAtEnd).toBeGreaterThan(395);
  });

  test("the cutter ends ten 427.5 m rolls per rack, holding the roll through a mid-roll stop", () => {
    expect(cutter.stopped).toBe(true);
    expect(cutter.lotChanged).toBe(true);
    expect(cutter.heldDrift).toBeLessThan(2);
    // nine roll ends inside the rack, the tenth with the rack's last patch
    expect(cutter.splices).toBe(10);
    expect(cutter.unwound).toBeGreaterThan(9 * 427.5 * 0.97);
    expect(cutter.unwound).toBeLessThan(10 * 427.5 * 1.01);
  });
});
