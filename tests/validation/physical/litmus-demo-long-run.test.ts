import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { bootTemplate } from "../template-stack.ts";

/**
 * The Litmus Edge demo runs unattended for days. This runs the AcmePrecision Detroit
 * template for five simulated days at its own seed: every asset stays out of its critical
 * stage (maintenance plans service them first), tool changes reset OP10's tool wear, and
 * the line keeps producing every hour at a believable OEE.
 *
 * Run: bun test tests/validation/physical/litmus-demo-long-run.test.ts
 */

const DEMO_TEMPLATE = resolve(
  import.meta.dir,
  "../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
);
const STATIONS = [
  "cnc-op10",
  "cnc-op20",
  "robot-transfer",
  "press-op40",
  "conveyor-inspect",
  "robot-pack",
];
const DAYS = 5;
const TICKS_PER_HOUR = 12;

describe("Litmus demo: Detroit runs unattended for days", () => {
  test("no asset reaches critical, tool wear resets, and line OEE stays believable", async () => {
    const s = await bootTemplate(DEMO_TEMPLATE, { seed: 20261015, timeMultiplier: 300 });
    const ids = [...s.runtime.getAssets().keys()];
    const stages = new Set<string>();
    let maxWear = 0;
    const hourly: { sched: number; run: number; good: number; scrap: number }[] = [];
    for (let i = 0; i <= DAYS * 24 * TICKS_PER_HOUR; i++) {
      if (i % TICKS_PER_HOUR === 0)
        hourly.push({
          sched: s.read("cnc-op10", "scheduled_time_s"),
          run: s.read("cnc-op10", "time_running_s"),
          good: s.read("robot-pack", "good_count"),
          scrap: STATIONS.reduce((sum, id) => sum + s.read(id, "scrap_count"), 0),
        });
      s.scheduler.tick();
      for (const id of ids) stages.add(s.graph.getNode(id)?.lifecycleStage ?? "");
      maxWear = Math.max(maxWear, s.read("cnc-op10", "tool_wear_pct"));
    }

    expect(stages.has("critical")).toBe(false);
    expect(stages.has("advanced_wear")).toBe(true);
    // A 400-part tool change comes every ~5 h; without resets wear passes 100 % in days.
    expect(maxWear).toBeLessThan(20);
    const oee: number[] = [];
    for (let h = 1; h < hourly.length; h++) {
      const a = hourly[h - 1],
        b = hourly[h];
      if (!a || !b) continue;
      const made = b.good - a.good + (b.scrap - a.scrap);
      expect(b.good - a.good).toBeGreaterThan(30);
      const availability = (b.run - a.run) / (b.sched - a.sched);
      const performance = Math.min(1, (45 * made) / (b.run - a.run));
      oee.push(availability * performance * ((b.good - a.good) / made));
    }
    const mean = oee.reduce((sum, x) => sum + x, 0) / oee.length;
    expect(mean).toBeGreaterThan(0.75);
    expect(mean).toBeLessThan(0.9);
    expect(s.errors).toEqual([]);
  }, 300_000);
});
