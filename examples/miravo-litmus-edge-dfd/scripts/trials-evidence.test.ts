import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { type TrialEvidence, trials } from "./trials.ts";
import { serialReceipts, summarize } from "./trials-evidence.ts";

async function handoff(id: string) {
  const dir = await mkdtemp(join(tmpdir(), "detroit-handoff-"));
  try {
    const out = join(dir, "run");
    await trials(["--out", out, "--seed", "20261015", "--case", id]);
    const {
      results: [entry],
    } = await Bun.file(join(out, "private", "manifest.json")).json();
    const raw = await Bun.file(join(out, "operator", entry.file)).text();
    const lines = raw.split("\n");
    let largest = 0;
    for (let i = 0; i < lines.length; i += 40)
      largest = Math.max(largest, Buffer.byteLength(lines.slice(i, i + 40).join("\n")));
    expect(largest).toBeLessThan(50000);
    const path = join(out, "readable", entry.summary);
    const summary = await Bun.file(path).text();
    expect((await stat(path)).mode & 0o222).toBe(0);
    expect(Buffer.byteLength(summary)).toBeLessThan(50000);
    expect(new Bun.CryptoHasher("sha256").update(summary).digest("hex")).toBe(entry.summarySha256);
    expect(summary).toContain(entry.runId);
    expect(summary).toContain(entry.sha256);
    expect(summary).not.toMatch(/fault|seed|scenario|trueDimension|command|intervention|baseline/i);
    return { summary, lines };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("the readable handoff locates missing snapshots on the timeline, not a compacted sample axis", async () => {
  const { summary, lines } = await handoff("02");
  for (const signal of [
    "pump-coolant.flow_rate",
    "conveyor-inspect.good_count",
    "conveyor-inspect.scrap_count",
  ]) {
    expect(summary).toContain(`${signal} absent 10:04:11..10:07:10 n=180`);
  }
  expect(summary).toContain("robot-pack.good_count");
  expect(summary).toContain("mm/s");
  expect(JSON.parse(lines[1]?.replace(/,$/, "") ?? "")).toMatchObject({
    observedAt: "2026-10-05T10:03:00.000Z",
    signal: "header_pressure",
  });
}, 15000);

test("a single pressure trace discloses no other plant measurements or outcomes", async () => {
  const { summary } = await handoff("ambiguous");
  expect(summary).toContain("header_pressure [bar]");
  expect(summary).not.toMatch(/cnc|robot|press-op40|genset|grid|drive|leak|recovery|ambiguous/i);
}, 15000);

async function fixture() {
  const from = "2026-10-05T10:00:01.000Z";
  const source = await Bun.file(join(import.meta.dir, "../le-setup/le-template.json")).json();
  const catalog = buildCatalog(source, {
    runId: crypto.randomUUID(),
    startedAt: from,
    clock: "fixture",
  });
  catalog.signals = catalog.signals.filter(
    (s) =>
      ["grid_kw", "motor_current", "output_power"].includes(s.signal) &&
      ["compressor-001", "genset-001", "vfd-001"].includes(s.asset),
  );
  const evidence: TrialEvidence = {
    version: 1,
    from,
    to: "2026-10-05T10:00:04.000Z",
    intervalSeconds: 1,
    scope: "Fixture",
    recording: { catalog, observations: [], transitions: [] },
    parts: [],
  };
  return evidence;
}

test("demand pairs the maximum with simultaneous readings, not the maxima of other loads", async () => {
  const evidence = await fixture();
  const { observations } = evidence.recording;
  for (const [second, grid, amps, drive] of [
    [1, 50, 40, 1],
    [2, 70, 22, 2],
    [3, 20, 0, 3],
  ] as const) {
    const time = `2026-10-05T10:00:0${second}.000Z`;
    for (const [asset, signal, value] of [
      ["compressor-001", "motor_current", amps],
      ["vfd-001", "output_power", drive],
      ["genset-001", "grid_kw", grid],
    ] as const)
      observations.push({
        asset,
        signal,
        observedAt: time,
        ingestedAt: time,
        sourceAt: time,
        provenance: "miravo",
        value,
        quality: "good",
      });
  }
  const complete = summarize(evidence, "");
  expect(complete).toMatch(/10:00:02 .*grid=70 .*air=22 .*drive=2 /);
  expect(complete).toContain("0.025 kWh");
  expect(complete).toContain("0.003 USD");
  observations.splice(5, 1);
  const partial = summarize(evidence, "");
  expect(partial).toContain("grid_kw absent 10:00:02");
  expect(partial).not.toContain("kWh");
});

test("inspection handoff selects the full recheck, including attempts before the window", () => {
  const step = {
    station: "conveyor-inspect",
    started: 0,
    finished: 50,
    disposition: "good",
    inspection: {
      lower: 39.98,
      upper: 40.02,
      unit: "mm",
      readings: [
        { attempt: 1, time: 25, measured: 40.021, decision: "recheck" },
        { attempt: 2, time: 50, measured: 40.019, decision: "accept" },
      ],
    },
  } as const;
  const completions = [50, 55].map((handedOff, i) => ({
    serialId: `serial-${i}`,
    serialSeq: i + 1,
    flow: "detroit",
    runId: "run",
    lotId: "lot",
    lotSeq: 1,
    productId: 1,
    productCode: "DET-A",
    station: step.station,
    disposition: step.disposition,
    history: [{ ...step, handedOff }],
  }));
  for (const from of [50, 55]) {
    const parts = serialReceipts(completions, from, from + 5);
    expect(parts).toHaveLength(1);
    expect(parts[0]?.inspection?.readings.map((x) => x.measured)).toEqual([40.021, 40.019]);
  }
});

test("rechecks retain both measurements and only the observed packing receipt for that serial", async () => {
  const evidence = await fixture();
  const first = { at: evidence.from, measured: 40.021 };
  const last = { at: "2026-10-05T10:00:02.000Z", measured: 40.019 };
  const part = {
    lot: "lot-a",
    product: "DET-A",
    serial: "serial-a",
    started: first.at,
    at: last.at,
    station: "conveyor-inspect",
    disposition: "good",
  } as const;
  const limits = { lower: 39.98, upper: 40.02, unit: "mm" } as const;
  evidence.parts.push(
    { ...part, inspection: { ...limits, readings: [first, last] } },
    {
      ...part,
      serial: "serial-b",
      disposition: "scrap",
      inspection: { ...limits, readings: [first] },
    },
    { ...part, station: "robot-pack", inspection: undefined, at: "2026-10-05T10:00:03.000Z" },
  );
  const summary = summarize(evidence, "");
  expect(summary).toContain("lot-a DET-A");
  expect(summary).toContain("39.98..40.02 mm");
  expect(summary).toContain("inspected=2 rechecked=1 scrap=1 packed=1");
  expect(summary).toMatch(/serial-a .*40\.021@10:00:01.*above.*40\.019@10:00:02.*pack=10:00:03/);
  expect(summary).toMatch(/serial-b .*scrap.*pack=-/);
  expect(summary).not.toMatch(/escape|hold|defect|trueDimension/i);
});
