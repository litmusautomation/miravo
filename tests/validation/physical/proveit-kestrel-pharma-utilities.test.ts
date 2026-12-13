import { afterAll, describe, expect, test } from "bun:test";
import { bootKestrel, DAY, HOUR, type KestrelRig } from "../kestrel-rig.ts";

/**
 * Kestrel's utilities stay live over a simulated day and across the shift change. The lead
 * compressor loads and unloads around the header band while the lag unit stays unloaded, and the
 * process chiller keeps running on whatever its consumers draw, curing-room load alone included.
 * A compressor reads `running` while loaded, so its `stopped` readings are the unloaded spells.
 *
 * Run: bun test tests/validation/physical/proveit-kestrel-pharma-utilities.test.ts
 */

const MULTIPLIER = 10;
const SHIFT_END_S = 16 * HOUR;

interface Window {
  ticks: number;
  loaded: number;
  chillerRunning: number;
  chillerKw: number;
}

let rig: KestrelRig | undefined;
const windows = { day: blank(), night: blank() };
let headerMin = Number.POSITIVE_INFINITY;
let headerMax = Number.NEGATIVE_INFINITY;
let lagLoadedTicks = 0;
let leadStarts = 0;
let leadWasLoaded = false;

function blank(): Window {
  return { ticks: 0, loaded: 0, chillerRunning: 0, chillerKw: 0 };
}

afterAll(async () => {
  await rig?.close();
});

async function simulated(): Promise<KestrelRig> {
  if (rig) return rig;
  rig = await bootKestrel({ multiplier: MULTIPLIER });
  while (rig.simTime() < DAY) {
    rig.tick();
    const t = rig.simTime();
    const loaded = rig.value("air-compressor-01", "running") === true;
    if (loaded && !leadWasLoaded) leadStarts++;
    leadWasLoaded = loaded;
    if (rig.value("air-compressor-02", "running") === true) lagLoadedTicks++;
    const header = rig.num("air-system-01", "header_pressure");
    headerMin = Math.min(headerMin, header);
    headerMax = Math.max(headerMax, header);
    const w = t < SHIFT_END_S ? windows.day : windows.night;
    w.ticks++;
    if (loaded) w.loaded++;
    if (rig.value("process-chiller-01", "compressor_active") === true) w.chillerRunning++;
    w.chillerKw += rig.num("process-chiller-01", "cooling_load_kw");
  }
  return rig;
}

describe("Kestrel utilities over 24 simulated hours", () => {
  test("the lead compressor loads and unloads, the lag unit stays unloaded", async () => {
    await simulated();
    expect(leadStarts).toBeGreaterThan(50);
    for (const w of [windows.day, windows.night]) {
      expect(w.loaded / w.ticks).toBeGreaterThan(0.1);
      expect(w.loaded / w.ticks).toBeLessThan(0.8);
    }
    expect(lagLoadedTicks).toBe(0);
  });

  test("the header holds its band", async () => {
    await simulated();
    expect(headerMin).toBeGreaterThan(7.0);
    expect(headerMax).toBeLessThan(9.0);
  });

  test("the chiller runs through the day and carries the curing rooms' load after the shift", async () => {
    await simulated();
    expect(windows.day.chillerRunning / windows.day.ticks).toBeGreaterThan(0.98);
    expect(windows.night.chillerRunning / windows.night.ticks).toBeGreaterThan(0.98);
    expect(windows.night.chillerKw / windows.night.ticks).toBeGreaterThan(1);
    expect(windows.day.chillerKw / windows.day.ticks).toBeGreaterThan(
      windows.night.chillerKw / windows.night.ticks,
    );
  });
});
