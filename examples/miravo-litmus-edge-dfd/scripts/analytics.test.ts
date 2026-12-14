import { expect, test } from "bun:test";
import {
  type Fields,
  oeeAfterBreak,
  power,
  processor,
  start,
  stations,
} from "./analytics-test-helper";
import { renderApplianceTemplate } from "./appliance-template";

type Send = ReturnType<typeof processor>;

const air = "compressor-001";
const press = "press-op40";
const running = { run_id: "first", state_label: "running" };
const down = { ...running, state_label: "down_unplanned" };
const low = { header_pressure: 5.4 };
const high = { header_pressure: 7 };

test("M01 Edge replay: only measured S7 temperatures pass and an incomplete accelerometer cannot yield RMS", async () => {
  const recording = await Bun.file(`${import.meta.dir}/../fixtures/edge-v1.json`).json();
  const temp = processor("op40-oil-temp");
  const vib = processor("op10-vib");
  const readings: unknown[] = [];
  expect(recording.observations).toContainEqual(
    expect.objectContaining({ asset: "cnc-op10", signal: "vibration_x" }),
  );
  for (const row of recording.observations) {
    const time = Date.parse(row.observedAt) - start;
    const m = { [row.signal]: row.value };
    if (row.signal === "vibration_x") expect(vib(time, row.asset, m)).toEqual({});
    if (row.signal !== "oil_temperature") continue;
    const out = temp(time, row.asset, m, { quality: row.quality });
    if (out.timestamp) readings.push(out.value);
  }
  expect(readings).toEqual([
    35.206006226, 34.5852407984, 34.7335652811, 34.4698773118, 35.0741622413, 34.9862662516,
  ]);
});

test("anomalies reject malformed limits, delayed duplicates and expired observations", () => {
  const detector = processor("flag-anomaly");
  const sample = {
    asset: press,
    signal: "oil_temperature",
    value: 60.5,
    movingAverage: 50,
    lowerLimit: 40,
    upperLimit: 60,
    movingStandardDeviation: 3,
  };
  expect(detector(1000, "", {}, sample)).toMatchObject({
    anomaly: 1,
    source: "press-op40/oil_temperature",
  });
  expect(detector(800, "", {}, sample, 1200)).toEqual({});
  expect(detector(2000, "", {}, { ...sample, lowerLimit: null })).toEqual({});
  expect(detector(3000, "", {}, sample, 6500)).toEqual({});
});

test("health uses measured components only, excluding incomplete and expired assets from the minimum", () => {
  const send = processor("health-score");
  const pump = { vibration_radial: 7.1, bearing_temperature: 90, elapsed_s: 2 };
  send(-1000, "pump-coolant", { ...pump, elapsed_s: 1 });
  expect(send(0, "pump-coolant", pump)).toMatchObject({
    health_min: 0,
    worst_asset: "pump-coolant",
  });
  const healthy = { ...running, oil_temperature: 42, oil_level: 90 };
  const next = send(10000, press, healthy);
  expect(next).toMatchObject({ health_min: 100, worst_asset: press });
  expect(next.health_pump_coolant).toBeUndefined();
  expect(send(20000, press, { ...healthy, oil_level: { value: 85, quality: "bad" } })).toEqual({});
  expect(
    send(21000, press, { ...healthy, oil_temperature: { value: 42, timestamp: start + 15000 } }),
  ).toEqual({});
  expect(send(22000, press, healthy, {}, 26000)).toEqual({});
});

test.each([
  ["pump-vib", "value", 1],
  ["health-score", "health_min", 100],
] as const)(
  "%s rejects retained pump readings until the heartbeat advances at startup and after reset",
  (name, key, expected) => {
    const send = processor(name);
    const m = { vibration_radial: 1, bearing_temperature: 50, elapsed_s: 2 };
    for (const ms of [-2000, -1000])
      expect(send(ms, "pump-coolant", { ...m, elapsed_s: 1 })).toEqual({});
    expect(send(0, "pump-coolant", m)[key]).toBe(expected);
    for (let t = 1; t <= 10; t++) expect(send(t * 1000, "pump-coolant", m)).toEqual({});
    expect(send(11000, "pump-coolant", { ...m, elapsed_s: undefined })).toEqual({});
    expect(send(12000, "pump-coolant", { ...m, elapsed_s: 0 })).toEqual({});
    expect(send(13000, "pump-coolant", { ...m, elapsed_s: 1 })[key]).toBe(expected);
  },
);

test("late and duplicate readings do not enter native anomaly windows", () => {
  const send = processor("op40-oil-temp");
  const m = { oil_temperature: 44 };
  expect(send(1100, press, m).value).toBe(44);
  expect(send(1100, press, m)).toEqual({});
  expect(send(1000, press, m, {}, 1200)).toEqual({});
  expect(send(2100, press, m).value).toBe(44);
});

test("trend is observed, not a calibrated lifetime; a tool swap inside a minute discards the fit", () => {
  const send = processor("forecast");
  const cut = (t: number, wear: number) => {
    const v = 2 + t / 3000;
    return send(t * 1000, "cnc-op10", {
      ...running,
      vibration_x: v,
      vibration_y: v,
      vibration_z: v,
      tool_wear_pct: wear,
    });
  };
  for (let t = 0; t < 1200; t += 2) cut(t, 40 + t / 100);
  const trend = cut(1200, 52);
  expect(trend.cnc_op10_vibration_trend_per_h).toBeCloseTo(1.2, 3);
  expect(trend.cnc_op10_history_min).toBe(20);
  expect(trend.cnc_op10_tool_hours_to_change).toBeUndefined();
  expect(trend.cnc_op10_bearing_hours_to_limit).toBeUndefined();
  for (let t = 1202; t < 1230; t += 2) cut(t, t < 1216 ? 52 : 0);
  expect(cut(1230, 0)).toMatchObject({ cnc_op10_history_min: 0 });
  expect(send(1260000, "cnc-op20", running)).toEqual({});
});

test("M01 commissioning pressure dip alone cannot establish an air incident", async () => {
  const send = processor("correlate");
  const captured = await Bun.file(`${import.meta.dir}/../fixtures/commissioning-v1.json`).json();
  const readings = captured.observations.filter(
    (row: { signal: string }) => row.signal === "header_pressure",
  );
  expect(Math.min(...readings.map((row: { value: number }) => row.value))).toBeLessThan(4);
  for (const row of readings) {
    expect(
      send(
        Date.parse(row.observedAt) - start,
        row.asset,
        { header_pressure: row.value },
        { quality: row.quality },
      ),
    ).toEqual({});
  }
});

test("pressure alone, a pre-existing stop, old pressure and a former run do not establish an incident", () => {
  const send = processor("correlate");
  send(0, press, running);
  send(1000, press, down);
  expect(send(1100, air, low)).toEqual({});
  expect(send(2000, press, down)).toEqual({});
  send(3000, press, running);
  expect(send(4500, press, down)).toEqual({});
  send(5000, air, low);
  send(5100, press, { ...running, run_id: "new" });
  expect(send(5400, press, { ...down, run_id: "new" })).toEqual({});
  expect(send(5500, press, down)).toEqual({});
});

test("falling pressure links both robots at the first low poll and waits for both to recover", () => {
  const send = processor("correlate");
  send(14983, air, { header_pressure: 6.276 });
  send(15983, air, { header_pressure: 6.193 });
  send(16297, "robot-transfer", running);
  send(16405, "robot-pack", running);
  send(16983, air, { header_pressure: 6.012 });
  expect(send(17297, "robot-transfer", down)).toEqual({});
  expect(send(17405, "robot-pack", down)).toEqual({});
  const open = send(17983, air, { header_pressure: 5.978 });
  expect(open).toMatchObject({ status: "open", started_ms: start + 17983 });
  expect(open.affected_assets).toBe("robot-transfer, robot-pack");
  expect(open.summary).toMatch(/suspected/i);
  send(18983, air, high);
  send(19297, "robot-transfer", running);
  expect(send(19983, air, high)).toEqual({});
  expect(send(20405, "robot-pack", running)).toMatchObject({
    status: "closed",
    event_id: open.event_id,
  });
});

test.each([
  [1000, 6.012, 6.193, 2300, 3000],
  [1000, 7, 6.5, 2300, 3000],
  [1000, 6.193, 6.012, 2000, 3000],
  [0, 6.193, 6.012, 2300, 3000],
  [1000, 6.193, 6.012, 2100, 3101],
])(
  "reject unsupported early stop: %i ms, %f to %f bar, stop %i ms, low %i ms",
  (t, first, second, stop, poll) => {
    const send = processor("correlate");
    send(t, air, { header_pressure: first });
    send(1500, press, running);
    send(2000, air, { header_pressure: second });
    send(stop, press, down);
    expect(send(poll, air, low)).toEqual({});
  },
);

test.each(["continuous", "expired", "missing", "recovered"])(
  "delayed stop after a second low poll: %s pressure evidence",
  (mode) => {
    const send = processor("correlate");
    send(1000, air, { header_pressure: 6.193 });
    send(1300, "robot-pack", running);
    send(1950, air, { header_pressure: 6.012 });
    send(2950, air, { header_pressure: 5.978 });
    if (mode === "missing" || mode === "recovered") {
      send(3050, air, mode === "missing" ? {} : high);
      send(3250, air, low);
    }
    send(3900, air, { header_pressure: 5.9 });
    const event = send(2300, "robot-pack", down, {}, mode === "expired" ? 4000 : 3910);
    if (mode === "continuous") {
      expect(event).toMatchObject({
        status: "open",
        started_ms: start + 2950,
        affected_assets: "robot-pack",
      });
    } else expect(event).toEqual({});
  },
);

test("a low pressure observation arriving just after a coincident stop can still establish order", () => {
  const send = processor("correlate");
  send(0, press, running);
  expect(send(1000, press, down)).toEqual({});
  expect(send(1000, air, low, {}, 1400).status).toBe("open");
});

test("missing, unknown, late and cross-run station readings cannot close a physical stop", () => {
  const send = processor("stop-tracker");
  const open = send(0, press, down);
  expect(open).toMatchObject({ status: "open", category: "down_unplanned" });
  expect(send(500, press, { run_id: "first" })).toEqual({});
  expect(send(700, press, { ...running, state_label: "warming" })).toEqual({});
  expect(send(1000, press, running, { quality: "bad" })).toEqual({});
  expect(send(800, press, running, {}, 1100)).toEqual({});
  expect(send(2000, press, running)).toMatchObject({
    status: "closed",
    event_id: open.event_id,
    duration_s: null,
    reason: "unobserved:down_unplanned",
  });
  const second = send(3000, press, down);
  expect(second.event_id).not.toBe(open.event_id);
  expect(send(4000, press, { ...running, run_id: "new" })).toEqual({});
});

test("a gap while down marks the close unobserved even when the next sample is still down", () => {
  const send = processor("stop-tracker");
  const stop = { ...down, stop_reason: "interlock" };
  const open = send(0, press, stop);
  expect(send(3100, press, stop)).toEqual({});
  expect(send(4100, press, running)).toMatchObject({
    event_id: open.event_id,
    status: "closed",
    duration_s: null,
    reason: "unobserved:interlock",
  });
});

test("missing a heartbeat window restarts starvation debounce", () => {
  const send = processor("stop-tracker");
  const starved = { ...running, state_label: "starved" };
  send(0, press, starved);
  for (let t = 30000; t < 60000; t += 2000) expect(send(t, press, starved)).toEqual({});
  expect(send(60000, press, starved)).toMatchObject({ status: "open", started_ms: start + 30000 });
  expect(send(61000, press, running)).toMatchObject({ status: "closed", duration_s: 31 });
});

function sampleLine(send: Send, t: number, overrides: Fields = {}) {
  let output: Fields = {};
  for (const asset of stations) {
    const stopped =
      (asset === press && t >= 10 && t < 25) || (asset === "robot-transfer" && t >= 15 && t < 30);
    const row = send(t * 1000, asset, {
      ...(stopped ? down : running),
      scheduled_time_s: t,
      time_running_s: t / 2,
      good_count: t >= 40 ? 1 : 0,
      scrap_count: 0,
      ideal_cycle_time: 45,
      ...(asset === press ? overrides : {}),
    });
    if (row.timestamp) output = row;
  }
  return output;
}

test.each([0, 1])(
  "staggered polls keep %i early completions and defer changes beyond the common cutoff",
  (early) => {
    const send = oeeAfterBreak();
    const observe = (asset: string, ms: number, scheduled: number) => {
      const n = (scheduled >= 0.5 ? early : 0) + Number(scheduled >= 60);
      return send(ms, asset, {
        ...(asset === press && scheduled >= 58 && scheduled < 60 ? down : running),
        scheduled_time_s: scheduled,
        time_running_s: scheduled / 2,
        good_count: asset === "robot-pack" ? n : 0,
        scrap_count: asset === press ? n : 0,
        ideal_cycle_time: 45,
      });
    };
    const conveyor = "conveyor-inspect";
    const fast = stations.filter((s) => s !== conveyor);
    const outputs: Fields[] = [];
    for (let t = 0; t <= 105; t++) {
      for (const [i, name] of fast.entries()) observe(name, t * 1000 + i * 70, t);
      if (t === 0) {
        observe(press, 520, 0.5);
        observe("robot-pack", 600, 0.5);
      }
      const row = observe(conveyor, t * 1000 + 800, Math.max(0, t - 1));
      if (row.timestamp) outputs.push(row);
    }
    expect(outputs.map((row) => row.timestamp)).toEqual(
      [60, 75, 90, 105].map((t) => start + t * 1000 + 800),
    );
    expect(outputs[0]).toMatchObject({ good_parts: early, scrap_parts: early });
    expect(outputs[0]?.line_availability).toBeCloseTo(58 / 59, 4);
    expect(outputs[0]?.line_oee).toBeCloseTo((45 * early) / 59, 4);
    expect(outputs[1]).toMatchObject({ good_parts: early + 1, scrap_parts: early + 1 });
    expect(outputs[1]?.line_availability).toBeCloseTo(72 / 74, 4);
    expect(outputs[1]?.line_oee).toBeCloseTo((45 * (early + 1)) / 74, 4);
  },
);

test("OEE retains sub-frame stops and unions their overlap in scheduled seconds", () => {
  const send = oeeAfterBreak();
  const observe = (asset: string, t: number, stopped = false) =>
    send(t * 1000, asset, {
      ...(stopped ? down : running),
      scheduled_time_s: t,
      time_running_s: t / 2,
      good_count: t >= 45 ? 1 : 0,
      scrap_count: 0,
      ideal_cycle_time: 45,
    });
  for (const asset of stations) observe(asset, 0);
  observe(press, 1, true);
  observe("robot-transfer", 1.5, true);
  observe(press, 2);
  observe("robot-transfer", 2.5);
  for (const asset of stations)
    if (asset !== press && asset !== "robot-transfer") observe(asset, 2.5);
  let kpi: Fields = {};
  for (let t = 3; t <= 60; t++) for (const asset of stations) kpi = observe(asset, t);
  expect(kpi.line_availability).toBeCloseTo(58.5 / 60, 4);
  expect(kpi.line_performance).toBeCloseTo(45 / 58.5, 4);
});

test("OEE subtracts overlapping line stops once, exposes overspeed and leaves zero-output quality unknown", () => {
  const send = oeeAfterBreak();
  for (let t = 0; t < 60; t++) sampleLine(send, t);
  const kpi = sampleLine(send, 60);
  expect(kpi.line_availability).toBeCloseTo(40 / 60, 4);
  expect(kpi.line_performance).toBeCloseTo(45 / 40, 4);
  expect(kpi.line_oee).toBeCloseTo(45 / 60, 4);
  expect(kpi.press_op40_availability).toBeCloseTo(0.5);
  expect(kpi.good_parts).toBe(1);
  for (let t = 61; t < 120; t++) sampleLine(send, t, { good_count: 0 });
  expect(sampleLine(send, 120, { good_count: 0 })).toEqual({});
  const idle = sampleLine(send, 121, { good_count: 0 });
  expect(idle.good_parts).toBe(0);
  expect(idle.line_quality).toBeUndefined();
  expect(idle.line_oee).toBe(1e-6);
});

test.each(["stopped", "draining", "missing", "off_shift"])(
  "OEE after a minute: %s",
  async (mode) => {
    const send = oeeAfterBreak();
    const off = mode === "off_shift";
    let row: Fields = {};
    for (let t = 0; t <= 60; t += 2) {
      for (const asset of stations) {
        if (mode === "missing" && asset === press && t >= 56) continue;
        row = send(t * 1000, asset, {
          ...(off
            ? { ...running, state_label: "off_shift" }
            : asset === "cnc-op20"
              ? down
              : running),
          scheduled_time_s: off ? 0 : t,
          time_running_s: off || asset === "cnc-op20" ? 0 : t,
          good_count: Number(mode === "draining" && asset === "robot-pack" && t >= 10),
          scrap_count: 0,
          ideal_cycle_time: 45,
        });
        if (t < 60) expect(row).toEqual({});
      }
    }
    if (off || mode === "missing") return expect(row).toEqual({});
    expect(row.line_performance).toBeUndefined();
    if (mode === "draining") {
      expect(row.line_quality).toBeCloseTo(1);
      expect(row.line_oee).toBeUndefined();
      const source = await Bun.file(`${import.meta.dir}/../le-setup/le-template.json`).text();
      const template = JSON.parse(renderApplianceTemplate(source, { DETROIT_HOST: "192.0.2.10" }));
      const topic = "acme.detroit.kpi.line1.oee";
      const processors = template.analytics2.Processors;
      const publish = processors.find(
        (p: { Config: { settings: Fields } }) => p.Config.settings.topic === topic,
      );
      const gate = processors.find((p: { ID: string }) => p.ID === publish.InputEvents[0]);
      for (const settings of [gate.Config.settings, gate.State]) {
        expect(settings.rule).toBe("is not null");
        expect(row[settings.field_name]).toBe(start + 60000);
      }
      const route = template.cc.instances.find(
        (c: { topics: { localName: string }[] }) => c.topics[0]?.localName === topic,
      );
      const { mapping } = JSON.parse(route.config);
      const mapped = (key: string) => row[mapping[key].slice(3, -2)] ?? null;
      expect(mapped("line_availability")).toBe(1e-6);
      expect(mapped("good_parts")).toBe(1);
      expect(mapped("line_oee")).toBeNull();
    } else {
      expect(row.line_quality).toBeUndefined();
      expect(row.line_oee).toBe(1e-6);
    }
  },
);

test.each([{ run_id: "other" }, { scrap_count: null }, { time_running_s: 0 }])(
  "OEE waits for a common window after %j",
  (override) => {
    const send = oeeAfterBreak();
    for (let t = 0; t < 75; t++) sampleLine(send, t, t === 68 ? override : {});
    expect(sampleLine(send, 75)).toEqual({});
  },
);

test("energy integrates a transient even when it ends before the slowest twin publishes", () => {
  const send = processor("energy-calc");
  power(send, 0, 0, 12);
  send(1000, press, { ...running, power_draw: 46 });
  send(2000, press, { ...running, power_draw: 10 });
  for (let t = 2; t < 15; t++) power(send, t, 0, 12);
  const row = power(send, 15, 0, 12);
  expect(row.kwh_plant).toBeCloseTo((72 * 15 + 36) / 3600, 3);
});

test("energy integrates concurrent loads, suppresses reset and incomplete denominators and marks a missing drive", () => {
  const send = processor("energy-calc");
  for (let t = 0; t < 60; t++) power(send, t, 10, 12);
  const first = power(send, 60, 12, 12);
  expect(first.kw_plant).toBeCloseTo(72);
  expect(first.kwh_plant).toBeCloseTo(1.2);
  expect(first.kwh_per_good_part).toBeCloseTo(0.6);
  for (let t = 61; t <= 80; t++)
    expect(power(send, t, t === 61 ? 0 : 13, 12).kwh_per_good_part).toBeUndefined();
  for (let t = 81; t <= 100; t++) expect(power(send, t, 14, 12, press).kw_plant).toBeUndefined();
  const partial = power(send, 101, 15, null);
  expect(partial.kw_plant).toBeCloseTo(60);
  expect(partial.kw_vfd_001).toBeUndefined();
  expect(partial.coverage).toBe("partial");
  expect(partial.kwh_per_good_part).toBeUndefined();
});

test("air requires an observed stop after low pressure and fresh recovery at every affected station", () => {
  const send = processor("correlate");
  send(0, press, running);
  send(0, "robot-pack", running);
  expect(send(500, air, low)).toEqual({});
  const open = send(1000, press, down);
  expect(open).toMatchObject({
    status: "open",
    root_value: 5.4,
    started_ms: start + 1000,
    affected_assets: press,
  });
  expect(open.summary).toMatch(/suspected/i);
  expect(send(1200, "robot-pack", down)).toEqual({});
  send(1500, air, high);
  send(2000, "robot-pack", running);
  expect(send(2500, air, high)).toEqual({});
  expect(send(3000, press, {}, { quality: "bad" })).toEqual({});
  expect(send(6000, press, running)).toEqual({});
  expect(send(6500, air, high)).toEqual({});
  expect(send(7500, air, high)).toEqual({});
  expect(send(8000, press, running)).toEqual({});
  const closed = send(8100, "robot-pack", running);
  expect(closed).toMatchObject({
    event_id: open.event_id,
    status: "closed",
    duration_s: null,
    ended_ms: start + 8100,
    summary: expect.stringMatching(/^unobserved:/),
    lost_parts: null,
  });
  expect(closed.affected_assets).toContain("robot-pack");
  expect(send(8500, air, high)).toEqual({});
});
