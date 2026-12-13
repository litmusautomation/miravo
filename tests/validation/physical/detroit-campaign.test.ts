import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { campaign } from "../../../examples/miravo-litmus-edge-dfd/scripts/campaign.ts";
import { Ledger } from "../../../examples/miravo-litmus-edge-dfd/scripts/campaign-ledger.ts";
import { recordingSchema } from "../../../examples/miravo-litmus-edge-dfd/scripts/evidence.ts";

test("paired Detroit recordings isolate pressure loss and recovery without exposing the commands or private dimensions", async () => {
  const root = await mkdtemp(join(tmpdir(), "detroit-campaign-"));
  try {
    const out = join(root, "paired");
    const [control, leak] = await campaign(["--out", out, "--pair", "--seed", "20261015"]);
    if (!control || !leak) throw new Error("Produce both matched reports.");
    expect(control.runId).not.toBe(leak.runId);
    expect(control.shipped).toBeGreaterThan(leak.shipped);
    expect(leak.firstPackSeconds).toBeGreaterThan(170);
    expect(leak.firstPackSeconds).toBeLessThan(250);
    const traces = [];
    for (const report of [control, leak]) {
      expect(report.attempted).toBe(report.shipped + report.scrap + report.wip);
      expect(report.byRecipe["DET-A"]?.attempted).toBe(report.attempted);
      expect(report.byShift["06:00-14:00"]?.shipped).toBe(report.shipped);
      const dir = join(out, "private", report.scenario ?? "");
      const events = (await Bun.file(join(dir, "serials.jsonl")).text())
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row));
      expect(events.map((e) => e.sequence)).toEqual(
        Array.from({ length: report.completions }, (_, i) => i + 1),
      );
      expect(
        events.filter((e) => e.station === "robot-pack" && e.disposition === "good"),
      ).toHaveLength(report.shipped);
      expect(events.some((e) => typeof e.trueDimensionMm === "number")).toBe(true);
      const day = await Bun.file(join(dir, "day-1.json")).json();
      expect(day.utilities.kWh.sampled).toBeGreaterThan(1);
      expect(day.utilities.driveMeterKWh).toBeCloseTo(day.utilities.kWh.driveOutput, 4);
      const raw = await Bun.file(join(out, `${report.runId}.json`)).text();
      expect(raw).not.toMatch(/leak|fault|trueDimension|scenario|intervention|seed/i);
      const { catalog, observations } = recordingSchema.parse(JSON.parse(raw));
      expect(catalog.clock).toBe("accelerated");
      expect(catalog.signals.find((s) => s.signal === "header_pressure")?.unit).toBe("bar");
      expect(
        observations.every(
          (s) =>
            s.quality === "good" &&
            s.sourceAt &&
            s.sourceAt <= s.observedAt &&
            s.observedAt <= s.ingestedAt,
        ),
      ).toBe(true);
      traces.push(
        observations.filter((s) => s.signal === "header_pressure").map((s) => Number(s.value)),
      );
    }
    const [healthy = [], incident = []] = traces;
    expect(healthy).toHaveLength(720);
    expect(incident.slice(0, 250)).toEqual(healthy.slice(0, 250));
    expect(Math.min(...healthy)).toBeGreaterThan(6.5);
    expect(Math.min(...incident)).toBeLessThan(5);
    expect(incident.at(-1)).toBeGreaterThan(6.5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

test("scrap closes a blank once and a skipped stage cannot be booked as a reject", () => {
  const ledger = new Ledger();
  const station = "cnc-op10";
  ledger.start(
    (_, key) => (key === "stock_remaining" ? 0 : 1),
    (_, key) => (key === "serial_id" ? "run:1" : "run"),
    1,
    "day",
  );
  const event = {
    flow: "detroit",
    station,
    serialSeq: 1,
    serialId: "run:1",
    lotId: "run",
    lotSeq: 1,
    runId: "run",
    productCode: "run",
    productId: 1,
    disposition: "scrap",
    history: [{ station, started: 0, finished: 45, handedOff: null, disposition: "scrap" }],
  } as const;
  expect(() =>
    ledger.complete(
      {
        ...event,
        station: "robot-pack",
        history: [{ ...event.history[0], station: "robot-pack" }],
      },
      45,
      "day",
    ),
  ).toThrow("out-of-order");
  ledger.complete(event, 45, "day");
  expect(ledger.total.report()).toMatchObject({ attempted: 1, scrap: 1, shipped: 0 });
  expect(() => ledger.complete(event, 45, "day")).toThrow("duplicate");
  expect(() => ledger.reconcile(() => 0, [], 45)).toThrow("physical counters");
});
