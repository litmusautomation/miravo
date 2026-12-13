import { afterAll, describe, expect, test } from "bun:test";
import { EngineStateSnapshotSchema } from "../../../packages/shared/src/index.ts";
import { bootKestrel, type KestrelRig } from "../kestrel-rig.ts";

/**
 * Kestrel boots live through the loader `miravo start` uses: all 28 ProveIt assets under their
 * exact display names, the die cutter cutting ~335 patches a minute from pre-cured rolls within
 * the first minute, no quarantined asset, at least 250 live variable members, and tick times
 * well under the 1 s tick.
 *
 * Run: bun test tests/validation/physical/proveit-kestrel-pharma-boot.test.ts
 */

const PROVEIT_NAMES = [
  "Dispensing booth",
  "Kettle",
  "Planetary mixer 1",
  "Planetary mixer 2",
  "Slot-die coater",
  "Curing room B",
  "Curing room A",
  "Rotary die cutter",
  "Pouching machine",
  "Cartoner",
  "Case packer",
  "Dock case counter",
  "Air compressor 1",
  "Air compressor 2",
  "Compressed air system",
  "Process chiller",
  "Purified water system",
  "Production hall air handler",
  "Heating hot water boiler",
  "Natural gas meter",
  "Main power meter",
  "Blending sub-meter",
  "Coating sub-meter",
  "Packaging sub-meter",
  "Building services sub-meter",
  "Utilities sub-meter",
  "Environmental monitoring",
  "Rooftop weather station",
];

let rig: KestrelRig | undefined;
const tickMs: number[] = [];

afterAll(async () => {
  await rig?.close();
});

async function booted(): Promise<KestrelRig> {
  if (rig) return rig;
  rig = await bootKestrel({ multiplier: 1 });
  rig.tick(1);
  return rig;
}

describe("Kestrel boots live", () => {
  test("every ProveIt asset is there under its exact display name", async () => {
    const r = await booted();
    const names = r.engine.getAssetDetails().map((a) => a.name);
    expect(names).toHaveLength(28);
    expect([...names].sort()).toEqual([...PROVEIT_NAMES].sort());
  });

  test("the cutter runs at ~335 patches a minute from pre-cured rolls within the first minute", async () => {
    const r = await booted();
    const cutter = "die-cutter-01";
    expect(r.value(cutter, "state_label")).toBe("running");
    expect(String(r.value(cutter, "lot_id"))).toMatch(/^[A-Z0-9]+-\d{6}$/);
    const before = r.num(cutter, "good_count");
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      r.tick();
      tickMs.push(performance.now() - t0);
    }
    const cut = r.num(cutter, "good_count") - before;
    // 335/min less the 0.2 % burr rejects, over the 60 s after tick 1
    expect(cut).toBeGreaterThanOrEqual(325);
    expect(cut).toBeLessThanOrEqual(335);
    expect(r.num(cutter, "web_speed")).toBeGreaterThan(48);
    expect(r.num(cutter, "cuts_per_min")).toBeGreaterThan(320);
    expect(r.value(cutter, "state_label")).toBe("running");
  });

  test("two minutes on: nothing quarantined, no engine errors, no tick overruns, p95 tick under 200 ms", async () => {
    const r = await booted();
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      r.tick();
      tickMs.push(performance.now() - t0);
    }
    const core = r.engine.getMetrics().core;
    expect(core.assetCount).toBe(28);
    expect(core.quarantinedAssetCount).toBe(0);
    expect(core.engineErrorsCount).toBe(0);
    expect(core.tickOverrunsCount).toBe(0);
    const sorted = [...tickMs].sort((a, b) => a - b);
    expect(sorted.length).toBe(120);
    expect(sorted[Math.floor(sorted.length * 0.95)] ?? Infinity).toBeLessThan(200);
  });

  test("at least 250 live variable members, and the engine state stays a valid snapshot", async () => {
    const r = await booted();
    const variables = r.engine
      .getAssetDetails()
      .flatMap((a) => a.members)
      .filter((m) => m.kind === "variable");
    expect(variables.length).toBeGreaterThanOrEqual(250);
    expect(variables.every((m) => m.value !== undefined && m.quality !== "bad")).toBe(true);
    // buffer levels are whole units even while the cutter and dock are mid-lot
    expect(() => EngineStateSnapshotSchema.parse(r.engine.getState())).not.toThrow();
  });
});
