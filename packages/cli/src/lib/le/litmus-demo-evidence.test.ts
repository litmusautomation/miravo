import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const demo = resolve(import.meta.dir, "../../../../../examples/miravo-litmus-edge-dfd");
const script = (name: string) => join(demo, `scripts/${name}.ts`);
const source = await Bun.file(join(demo, "le-setup/le-template.json")).text();
const runId = "473a6e42-d284-41f2-a956-a9f347081361";
const startedAt = "2026-01-01T00:00:00Z";
const args = [process.execPath, script("catalog"), runId, startedAt, "fixture"];

const recording = await import(script("recording"));

test("fresh polls and device heartbeats keep flat readings good; three misses invalidate them", () => {
  const quality = recording.observationQuality;
  const health = { startedMs: 0, heartbeatMs: 1000, lastHeartbeatMs: null, read: null };
  expect(quality(health, 2999)).toBe("warming");
  expect(quality(health, 3000)).toBe("missing");
  const unchanged = { ...health, lastHeartbeatMs: 9000, read: { observedMs: 500, good: true } };
  expect(quality(unchanged, 11999)).toBe("good");
  expect(quality(unchanged, 12000)).toBe("stale");
  expect(quality({ ...unchanged, lastHeartbeatMs: 12000 }, 12000)).toBe("good");
  expect(quality({ ...unchanged, read: { observedMs: 9000, good: false } }, 9001)).toBe("bad");
  expect(quality({ ...health, read: { observedMs: 500, good: true } }, 3500)).toBe("stale");
});

const fixture = join(demo, "fixtures/synthetic-v1.json");
const synthetic = await Bun.file(fixture).json();

test("v1 fixture replay is stable across transport ordering and retains duplicate arrivals", () => {
  const digest = "9537fd52cd653fb830cd6dd4725a46bbd9d4386e7ab96e686f4f3d23d9b2adfe";
  const result = Bun.spawnSync([process.execPath, script("recording"), fixture, "fixture"]);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual({
    version: 1,
    clock: "fixture",
    runId,
    sha256: digest,
  });
  const reordered = structuredClone(synthetic);
  reordered.catalog.signals.reverse();
  reordered.observations.reverse();
  reordered.transitions.reverse();
  const replay = recording.replayRecording(reordered, "fixture");
  expect(replay.sha256).toBe(digest);
  expect(replay.data).toEqual(synthetic);
  reordered.transitions.pop();
  expect(recording.replayRecording(reordered, "fixture").sha256).not.toBe(digest);
});

test("replay includes arrivals at the start, excludes the end, and allows empty windows", () => {
  const window = (from: string, to: string) =>
    recording.replayRecording(synthetic, "fixture", { from, to }).data;
  const close = "2026-01-01T00:00:03.800Z";
  const delayed = "2026-01-01T00:00:05Z";
  expect(window(close, delayed).transitions).toEqual(synthetic.transitions.slice(0, 2));
  expect(window(delayed, "2026-01-01T00:00:05.250Z").transitions).toEqual([
    synthetic.transitions[2],
  ]);
  expect(window("2026-01-01T00:00:06Z", "2026-01-01T00:01:00Z")).toMatchObject({
    observations: [],
    transitions: [],
  });
  expect(() => window(delayed, close)).toThrow();
});

test("replay orders and clips arrivals at full UTC fractional precision", () => {
  const at = (fraction: string) => `2026-01-01T00:00:00.${fraction}Z`;
  const earlier = { ...synthetic.observations[0], ingestedAt: at("150500000000000000001") };
  const later = { ...synthetic.observations[1], ingestedAt: at("150500000000000000002") };
  const source = { ...synthetic, observations: [later, synthetic.observations[0], earlier] };
  const replay = (from: string, to: string) =>
    recording.replayRecording(source, "fixture", { from, to }).data.observations;
  expect(replay(at("150500"), at("200"))).toEqual([earlier, later]);
  expect(replay(`${earlier.ingestedAt.slice(0, -1)}0Z`, later.ingestedAt)).toEqual([earlier]);
  expect(replay(at("15"), at("150000"))).toEqual([]);
  expect(() => replay(later.ingestedAt, earlier.ingestedAt)).toThrow(/end/);
});

test("rejects incompatible versions, private fields, fabricated clocks and invalid quality", () => {
  expect(() => recording.replayRecording(synthetic, "live")).toThrow(/clock/);
  const first = synthetic.observations[0];
  for (const invalid of [
    { ...synthetic, catalog: { ...synthetic.catalog, version: 2 } },
    { ...synthetic, privateTrace: [] },
    ...[
      { sourceAt: startedAt },
      { quality: "bad" },
      { asset: "unmapped" },
      { observedAt: "2026-01-01T00:00:00-05:00" },
    ].map((change) => ({ ...synthetic, observations: [{ ...first, ...change }] })),
  ])
    expect(() => recording.replayRecording(invalid, "fixture")).toThrow();
});

interface Entry {
  asset: string;
  signal: string;
  displayTag: string;
  unit: string | null;
  route: string;
}

test("rendered local exports keep their wire offsets but not private deployment settings", async () => {
  const { renderApplianceTemplate } = await import(script("appliance-template"));
  const rendered = JSON.parse(renderApplianceTemplate(source, { DETROIT_HOST: "192.0.2.15" }));
  for (const { Dev, Registers } of rendered.devicehub.Devs) {
    Dev.settings.Password = "not-public";
    for (const reg of Registers)
      if (reg.tag_name === "header_pressure") reg.settings.address = "101";
  }
  const file = join(tmpdir(), `.catalog-${crypto.randomUUID()}.json`);
  try {
    await Bun.write(file, JSON.stringify(rendered));
    const result = Bun.spawnSync([...args, file]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("H @101 float32");
    expect(result.stdout.toString()).not.toMatch(/192\.0\.2\.15|not-public/);
  } finally {
    await Bun.file(file).delete();
  }
});

test("catalog CLI publishes every Detroit mapping without exporting connection details", () => {
  const result = Bun.spawnSync(args);
  expect(result.exitCode).toBe(0);
  const catalog: { signals: Entry[] } = JSON.parse(result.stdout.toString());
  expect(catalog).toMatchObject({
    version: 1,
    runId,
    startedAt,
    clock: "fixture",
    origin: "miravo:acme-detroit",
  });
  const { signals } = catalog;
  const devices: { Registers: unknown[] }[] = JSON.parse(source).devicehub.Devs;
  expect(signals).toHaveLength(devices.flatMap((d) => d.Registers).length);
  expect(new Set(signals.map((s) => s.displayTag)).size).toBe(11);
  expect(result.stdout.toString()).not.toContain(".internal");
  const find = (asset: string, signal: string) =>
    signals.find((s) => s.asset === asset && s.signal === signal);
  expect(find("cnc-op10", "bearing_temp")).toMatchObject({
    displayTag: "DET-L01-OP10",
    unit: "degC",
    route: "ns=1;s=AcmePrecision/Detroit/Production/Line-1/cnc-op10/bearing_temp",
    update: "on-change",
    heartbeatMs: 5000,
  });
  expect(find("pump-coolant", "elapsed_s")).toMatchObject({
    displayTag: "DET-UTL-P01",
    unit: "s",
    route: "AcmePrecision/Detroit/Utilities/Process-Cooling/pump-coolant/elapsed_s",
    update: "on-change",
    heartbeatMs: 1000,
  });
  expect(find("compressor-001", "header_pressure")).toMatchObject({
    unit: "bar",
    route: "H @10 float32",
    update: "periodic",
    heartbeatMs: 1000,
  });
  expect(find("press-op40", "oil_temperature")).toMatchObject({
    unit: "degC",
    route: "DB2,LREAL2928",
  });
  expect(find("press-op40", "run_command")).toMatchObject({ unit: null, route: "DB2,DBX3234.0" });
  expect(find("conveyor-inspect", "scheduled_time_s")?.unit).toBe("s");
  for (const field of ["inspection_measured_mm", "inspection_lower_mm", "inspection_upper_mm"])
    expect(find("conveyor-inspect", field)?.unit).toBe("mm");
});

test("commissioning replay keeps protocol readings separate from plant observations", async () => {
  const captured = await Bun.file(join(demo, "fixtures/commissioning-v1.json")).json();
  const { data, sha256 } = recording.replayRecording(captured, "live");
  expect(sha256).toBe("258bda03bd588d126bdb59780e9e0b6227542901dad5aef5173800b65d321dbb");
  expect(data.catalog.signals.map((s: { protocol: string }) => s.protocol).sort()).toEqual([
    "modbus",
    "mqtt",
    "opcua",
    "s7",
  ]);
  for (const signal of data.catalog.signals) {
    const values = new Set();
    for (const reading of data.observations) {
      if (reading.provenance !== "protocol" || reading.asset !== signal.asset) continue;
      expect(reading.signal).toBe(signal.signal);
      expect(reading.sourceAt !== null).toBe(signal.protocol === "opcua");
      values.add(reading.value);
    }
    expect(values.size).toBe(2);
  }
  const { data: window } = recording.replayRecording(captured, "live", {
    from: "2026-12-13T22:09:00Z",
    to: "2026-12-13T22:12:00Z",
  });
  expect(window.observations.length).toBeGreaterThan(1);
  for (const reading of window.observations) {
    expect(reading.provenance).toBe("miravo");
    expect(reading.signal).toBe("header_pressure");
    expect(reading.value).toBeLessThan(4);
  }
});

test("Edge replay preserves failed press polls and the first measured recovery across all four routes", async () => {
  const capture = await Bun.file(join(demo, "fixtures/edge-v1.json")).json();
  const { data, sha256 } = recording.replayRecording(capture, "live");
  expect(sha256).toBe("29cb97a38d461d5d71266bb2997ed612408642de27c162315092811d51f5a816");
  const changes = new Map<string, Set<unknown>>();
  const press = [];
  for (const sample of data.observations) {
    expect(sample.provenance).toBe("edge");
    expect(sample.sourceAt).toBeNull();
    expect(sample.observedAt <= sample.ingestedAt).toBe(true);
    if (sample.asset === "press-op40") press.push(sample);
    if (sample.quality === "good") {
      const values = changes.get(sample.asset) ?? new Set<unknown>();
      values.add(sample.value);
      changes.set(sample.asset, values);
    }
  }
  expect(changes.size).toBe(4);
  for (const values of changes.values()) expect(values.size).toBeGreaterThan(1);
  expect(press.slice(0, 4).map(({ quality, value }) => [quality, value])).toEqual(
    Array(4).fill(["bad", null]),
  );
  expect(press[4]).toMatchObject({ quality: "good", value: 35.206006226 });
  expect(data.observations).toContainEqual(
    expect.objectContaining({
      signal: "vibration_x",
      observedAt: "2026-12-13T22:53:19.969Z",
      value: 2.5253460004701274,
    }),
  );
});
