import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot, campaign } from "../../../examples/miravo-litmus-edge-dfd/scripts/campaign.ts";
import { Ledger } from "../../../examples/miravo-litmus-edge-dfd/scripts/campaign-ledger.ts";
import { Recovery } from "../../../examples/miravo-litmus-edge-dfd/scripts/campaign-trace.ts";
import { recordingSchema } from "../../../examples/miravo-litmus-edge-dfd/scripts/evidence.ts";

test("paired Detroit recordings isolate pressure loss and recovery without exposing the commands or private dimensions", async () => {
  const root = await mkdtemp(join(tmpdir(), "detroit-campaign-"));
  try {
    const out = join(root, "paired");
    const [control, leak] = await campaign(["--out", out, "--pair", "--seed", "20261015"]);
    if (!control || !leak) throw new Error("Produce both matched reports.");
    expect((await stat(out)).mode & 0o777).toBe(0o700);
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
      if (report.scenario === "leak") {
        const recovery = report.recovery;
        if (!recovery?.restoredAt || !recovery.clearedAt)
          throw new Error("Missing air or press recovery.");
        const recovered = events.filter((e) => e.serialSeq === recovery.recoveredSerial);
        const handoff = recovered.find((e) => e.station === "press-op40")?.step.handedOff;
        expect(handoff).toBeGreaterThan(recovery.restoredAt);
        expect(handoff).toBeGreaterThanOrEqual(recovery.clearedAt);
        expect(recovered.at(-1)?.station).toBe("robot-pack");
        expect(recovered.at(-1)?.step.handedOff).toBe(recovery.resumedAt);
      }
      const day = await Bun.file(join(dir, "day-1.json")).json();
      const leaks = report.days[0]?.incidents.filter(
        (incident) => incident.assetId === "compressor-001" && incident.fault === "valve_leak",
      );
      expect(day.incidents).toEqual(report.days[0]?.incidents);
      expect(leaks?.map((entry) => entry.event)).toEqual(
        report.scenario === "leak" ? ["fault:triggered", "fault:cleared"] : [],
      );
      if (report.scenario === "leak") expect(leaks?.[0]?.second).toBe(251);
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

test("a pre-pack minor stop leaves matched observations even when the leak delays the first pack", async () => {
  const root = await mkdtemp(join(tmpdir(), "detroit-delay-"));
  try {
    const [control, leak] = await campaign([
      "--out",
      join(root, "pair"),
      "--pair",
      "--seed",
      "266",
    ]);
    if (!control || !leak) throw new Error("Produce both matched reports.");
    expect(control.firstPackSeconds).toBeGreaterThan(250);
    expect(leak.firstPackSeconds).toBeGreaterThan(control.firstPackSeconds);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

test("draining downstream WIP after recharge does not prove a press restart", () => {
  const recovery = new Recovery();
  recovery.sample(false, 260, 6);
  recovery.sample(true, 280, 3);
  recovery.sample(true, 510, 7);
  recovery.shipped(2, 245, 520);
  expect(() => recovery.verify(true)).toThrow("air response");
  recovery.sample(false, 530, 7);
  recovery.shipped(3, 272, 540);
  expect(() => recovery.verify(true)).toThrow("air response");
  recovery.shipped(4, 541, 582);
  recovery.verify(true);
  expect(recovery.recoveredSerial).toBe(4);
  recovery.sample(true, 600, 7);
  expect(() => recovery.verify(true)).toThrow("air response");
  expect(recovery.restoredAt).toBe(600);
  recovery.sample(false, 610, 6);
  recovery.shipped(5, 611, 620);
  expect(() => recovery.verify(true)).toThrow("air response");
  recovery.sample(false, 630, 7);
  recovery.shipped(6, 631, 660);
  recovery.verify(true);
  recovery.sample(false, 661, 6);
  expect(() => recovery.verify(true)).toThrow("air response");
  expect(recovery.recoveredSerial).toBeNull();
});

test("each drill requires a new fault activation", async () => {
  const run = await boot(20261015);
  for (const [asset, fault] of [
    ["compressor-001", "valve_leak"],
    ["cnc-op10", "bearing_wear"],
  ] as const) {
    run.inject(asset, fault);
    expect(() => run.inject(asset, fault)).toThrow(fault);
  }
});

function blank(started: number, finished: number) {
  const ledger = new Ledger(["day", "swing", "night"]);
  const station = "cnc-op10";
  const second = Math.ceil(started);
  ledger.start(
    (_, key) => {
      if (key === "stock_remaining") return 0;
      if (key === "cycle_progress") return (second - started) / 45;
      if (key === "cycle_length_s") return 45;
      return 1;
    },
    (_, key) => (key === "serial_id" ? "run:1" : "run"),
    second,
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
    history: [{ station, started, finished, handedOff: null, disposition: "scrap" }],
  } as const;
  return { ledger, event };
}

test("14:00 owns exact starts and scrap but not fractional events before the boundary", () => {
  for (const [time, shift] of [
    [28799.875, "day"],
    [28800, "swing"],
  ] as const) {
    const start = blank(time, time + 45);
    expect(start.ledger.total.report().byShift[shift]?.attempted).toBe(1);
    const { ledger, event } = blank(time - 45, time);
    ledger.complete(event, 28800);
    expect(ledger.total.report().byShift[shift]?.scrap).toBe(1);
  }
});

test("06:00 carries only pre-boundary WIP into the next day while run totals include the settled tick", () => {
  for (const time of [86399.875, 86400]) {
    const before = time < 86400 ? 1 : 0;
    const after = 1 - before;
    const start = blank(time, time + 45).ledger;
    const first = start.closeDay();
    expect(first).toMatchObject({ openingWip: 0, attempted: before, closingWip: before });
    expect(first.byShift["day"]).toBeUndefined();
    expect(start.total.report().attempted).toBe(1);
    expect(start.active.size).toBe(1);
    const second = start.closeDay();
    expect(second).toMatchObject({ openingWip: before, attempted: after, closingWip: 1 });
    expect(second.byShift["day"]?.attempted ?? 0).toBe(after);

    const { ledger, event } = blank(time - 45, time);
    ledger.complete(event, 86400);
    const day = ledger.closeDay();
    expect(day).toMatchObject({ attempted: 1, scrap: before, closingWip: after });
    expect(day.byShift["day"]).toBeUndefined();
    expect(ledger.total.report()).toMatchObject({ attempted: 1, scrap: 1 });
    expect(ledger.active.size).toBe(0);
    const next = ledger.closeDay();
    expect(next).toMatchObject({ openingWip: after, attempted: 0, scrap: after, closingWip: 0 });
    expect(next.byShift["day"]?.scrap ?? 0).toBe(after);
  }
});

test("scrap closes a blank once and a skipped stage cannot be booked as a reject", () => {
  const { ledger, event } = blank(1, 45);
  expect(() =>
    ledger.complete(
      {
        ...event,
        station: "robot-pack",
        history: [{ ...event.history[0], station: "robot-pack" }],
      },
      45,
    ),
  ).toThrow("out-of-order");
  ledger.complete(event, 45);
  expect(ledger.total.report()).toMatchObject({ attempted: 1, scrap: 1, shipped: 0 });
  expect(() => ledger.complete(event, 45)).toThrow("duplicate");
  expect(() => ledger.reconcile(() => 0, [], 45)).toThrow("physical counters");
});
