import { expect, test } from "bun:test";
import { scripts } from "./analytics";
import {
  analytics2,
  type Fields,
  oeeAfterBreak,
  power,
  processor,
  start,
  stations,
} from "./analytics-test-helper";

const press = "press-op40";
const air = "compressor-001";
const running = { run_id: "first", state_label: "running" };
const down = { ...running, state_label: "down_unplanned" };
const low = { header_pressure: 5.4 };
const next = { ...running, run_id: "next" };

test("a zero-to-zero meter discontinuity starts a new stable integer epoch", () => {
  const send = processor("energy-calc");
  const first = power(send, 0, 0, 12);
  for (let t = 1; t < 4; t++) power(send, t, 0, 12, press);
  const resumed = power(send, 4, 0, 12);
  expect(resumed.kwh_plant).toBe(first.kwh_plant);
  expect(first.meter_epoch_ms).toBe(start);
  expect(resumed.meter_epoch_ms).toBe(start + 4000);
  for (let t = 5; t < 19; t++) power(send, t, 0, 12);
  expect(power(send, 19, 0, 12)).toMatchObject({ meter_epoch_ms: start + 4000, kwh_plant: 0.3 });
});

test("intermittent missing drive polls preserve the partial meter until coverage changes", () => {
  const send = processor("energy-calc");
  power(send, 0, 0, null);
  for (let t = 1; t < 15; t++) power(send, t, 0, null, "vfd-001");
  const partial = power(send, 15, 0, null);
  expect(partial.kwh_plant).toBeCloseTo(0.25, 3);
  expect(partial).toMatchObject({ coverage: "partial", meter_epoch_ms: start });
  expect(power(send, 16, 0, 12)).toMatchObject({
    coverage: "complete",
    meter_epoch_ms: start + 16000,
  });
  expect(power(send, 17, 0, null)).toMatchObject({
    coverage: "partial",
    meter_epoch_ms: start + 17000,
  });
});

test.each(["observed", "hidden", "reset"])(
  "OEE checks %s counter loss before unioning line stops",
  (mode) => {
    const send = oeeAfterBreak();
    let row: Fields = {};
    for (let t = 0; t <= 76; t += 2) {
      for (const asset of stations) {
        const target = asset === press;
        const loss = target && t >= 10 ? 2 : 0;
        row = send(t * 1000, asset, {
          ...(target && t === 8 && mode === "observed" ? down : running),
          scheduled_time_s: t,
          time_running_s: t - loss,
          time_down_unplanned_s: mode === "reset" ? 2 - loss : loss,
          good_count: Number(t >= 46),
          scrap_count: 0,
          ideal_cycle_time: 45,
        });
      }
      if (t !== 60 && t !== 76) continue;
      expect(row.good_parts).toBe(1);
      expect(row.line_quality).toBeCloseTo(1);
      if (mode === "observed") {
        expect(row.line_availability).toBeCloseTo((t - 2) / t, 4);
        expect(row.line_performance).toBeCloseTo(45 / (t - 2), 4);
      } else {
        expect(row.line_availability).toBeUndefined();
        expect(row.line_performance).toBeUndefined();
        expect(row.line_oee).toBeUndefined();
      }
    }
  },
);

test("a late conveyor counter leaves a gap, then OEE uses only the next complete window", () => {
  const send = oeeAfterBreak();
  const rows = new Map<number, Fields>();
  for (let t = 0; t <= 195; t++) {
    for (const [i, asset] of stations.entries()) {
      const belt = asset === "conveyor-inspect";
      const stopped = (belt && t === 62) || (asset === press && t >= 140 && t < 143);
      const loss = asset === press ? Math.max(0, Math.min(t - 140, 3)) : belt && t >= 63 ? 0.5 : 0;
      const row = send(t * 1000 + i * 157, asset, {
        ...(stopped ? down : running),
        scheduled_time_s: t,
        time_running_s: t - loss,
        time_down_unplanned_s: belt && t === 63 ? 0 : loss,
        good_count: Number(t >= 45) + Number(t >= 90) + Number(t >= 135),
        scrap_count: 0,
        ideal_cycle_time: 45,
      });
      if (row.timestamp) rows.set(t, row);
    }
  }
  expect(rows.get(60)?.line_availability).toBeCloseTo(1);
  for (let t = 75; t < 180; t += 15) {
    expect(rows.get(t)?.line_quality).toBeCloseTo(1);
    expect(rows.get(t)?.line_availability).toBeUndefined();
    expect(rows.get(t)?.line_performance).toBeUndefined();
    expect(rows.get(t)?.line_oee).toBeUndefined();
  }
  for (const t of [180, 195]) {
    const row = rows.get(t);
    const planned = t - 120;
    expect(row?.line_availability).toBeCloseTo((planned - 3) / planned, 4);
    expect(row?.window_min).toBeCloseTo(t === 180 ? 1 : 1.3);
    expect(row?.good_parts).toBe(1);
    expect(row?.line_performance).toBeCloseTo(45 / (planned - 3), 4);
    expect(row?.line_oee).toBeCloseTo(45 / planned, 4);
  }
});

test.each([0, 0.5])(
  "OEE clips overlapping counter-timed transitions at a cutoff lagging by %f s",
  (lag) => {
    const send = oeeAfterBreak();
    let row: Fields = {};
    for (let t = 0; t <= 76; t += 2) {
      for (const asset of stations) {
        const planned = asset === "robot-pack" ? Math.max(0, t - lag) : t;
        const onset = asset === press ? 59 : asset === "cnc-op10" ? 59.5 : Infinity;
        const loss = Math.min(2, Math.max(0, planned - onset));
        row = send(t * 1000, asset, {
          ...(planned >= onset && planned < onset + 2 ? down : running),
          scheduled_time_s: planned,
          time_running_s: planned - loss,
          time_down_unplanned_s: loss,
          good_count: Number(planned >= 46),
          scrap_count: 0,
          ideal_cycle_time: 45,
        });
      }
      if (t !== 60 && t !== 76) continue;
      const runtime = t === 60 ? 59 : 76 - lag - 2.5;
      expect(row.line_availability).toBeCloseTo(runtime / (t - lag), 4);
      expect(row.line_performance).toBeCloseTo(45 / runtime, 4);
      expect(row.line_oee).toBeCloseTo(45 / (t - lag), 4);
    }
  },
);

test.each(["interrupted", "excess", "contradictory"])(
  "OEE rejects %s loss evidence at the cutoff",
  (mode) => {
    const send = oeeAfterBreak();
    let row: Fields = {};
    for (let t = 0; t <= 60; t += 2) {
      for (const asset of stations) {
        const stopped = asset === press && t >= (mode === "contradictory" ? 60 : 58);
        row = send(t * 1000, asset, {
          ...(stopped ? down : running),
          scheduled_time_s: t,
          time_running_s: stopped && mode !== "contradictory" ? 58 : t,
          time_down_unplanned_s: stopped && t === 60 ? (mode === "excess" ? 3 : 1) : 0,
          good_count: Number(t >= 46),
          scrap_count: 0,
          ideal_cycle_time: 45,
        });
      }
    }
    expect(row.good_parts).toBe(1);
    expect(row.line_availability).toBeUndefined();
    expect(row.line_performance).toBeUndefined();
    expect(row.line_oee).toBeUndefined();
  },
);

test("utility polls ahead of the line cannot suppress rollover or replay prior pressure", () => {
  const send = processor("correlate");
  send(0, press, running);
  send(1500, air, low);
  send(1000, press, next, {}, 1500);
  send(1500, air, low);
  send(1900, air, low);
  expect(send(1700, press, { ...down, run_id: "next" }, {}, 1900)).toEqual({});
  send(2500, air, { header_pressure: 7 });
  send(2000, press, next, {}, 2500);
  send(3500, air, low);
  send(4000, air, low);
  expect(send(3600, press, { ...down, run_id: "next" }, {}, 4100).status).toBe("open");
});

test("a delayed unseen pressure sample predating rollover cannot open a new incident", () => {
  const send = processor("correlate");
  send(0, press, running);
  send(1100, press, next);
  send(1000, air, low, {}, 1200);
  expect(send(1500, press, { ...down, run_id: "next" })).toEqual({});
});

test.each(["object", "JSON"])(
  "fresh utility envelopes reject pre-rollover %s measurements",
  (format) => {
    const send = processor("correlate");
    const pressure = (ms: number) => {
      const sample = { value: 5.4, timestamp: start + ms };
      return { header_pressure: format === "JSON" ? JSON.stringify(sample) : sample };
    };
    send(0, press, running);
    send(1100, press, next);
    send(1200, air, pressure(1000));
    expect(send(1500, press, { ...down, run_id: "next" })).toEqual({});
    send(1600, press, next);
    send(1700, air, pressure(1100));
    expect(send(1800, press, { ...down, run_id: "next" }).status).toBe("open");
  },
);

test("fresh twin frames cannot renew frozen conveyor health or energy during an MQTT hold", () => {
  const health = processor("health-score");
  const energy = processor("energy-calc");
  const conveyor = "conveyor-inspect";
  const poll = (t: number, scheduled: number) => {
    const m = {
      ...running,
      scheduled_time_s: String(scheduled),
      time_off_shift_s: "0",
      time_down_planned_s: "0",
      vibration_bearing: 1,
      head_pulley_temp: 45,
      motor_current: 5,
    };
    const ms = t * 1000;
    const score = health(ms, conveyor, m);
    expect(power(energy, t, 0, 12, conveyor)).toEqual({});
    return { score, demand: energy(ms, conveyor, m) };
  };
  expect(poll(0, 9)).toEqual({ score: {}, demand: {} });
  expect(poll(1, 10)).toMatchObject({
    score: { health_conveyor_inspect: 100 },
    demand: { kw_conveyor_inspect: 2.98, meter_epoch_ms: start + 1000 },
  });
  for (let t = 2; t <= 61; t++) {
    const ms = t * 1000;
    const score = health(ms, "cnc-op10", {
      ...running,
      vibration_x: 1,
      vibration_y: 1,
      vibration_z: 1,
      bearing_temp: 55,
      tool_wear_pct: 30,
    });
    health(ms, press, { ...running, oil_temperature: 45, oil_level: 90 });
    health(ms, air, { vibration: 1, discharge_temperature: 80, oil_pressure: 3 });
    if (t % 10 === 1) {
      expect(score).toMatchObject({
        health_cnc_op10: 100,
        health_press_op40: 100,
        health_compressor_001: 100,
      });
      expect(score.health_conveyor_inspect).toBeUndefined();
    }
    expect(poll(t, 10)).toEqual({ score: {}, demand: {} });
  }
  expect(poll(62, 71).demand).toMatchObject({
    kw_conveyor_inspect: 2.98,
    meter_epoch_ms: start + 62000,
    kwh_plant: 1e-6,
  });
  expect(poll(63, 71).demand).toEqual({});
  for (let t = 64; t < 77; t++) {
    const { score } = poll(t, t + 9);
    if (t === 71) expect(score.health_conveyor_inspect).toBe(100);
  }
  expect(poll(77, 86).demand).toMatchObject({ meter_epoch_ms: start + 62000, kwh_plant: 0.312 });
});

test.each([
  ["conveyor-inspect", "scheduled_time_s", { vibration_bearing: 1, head_pulley_temp: 45 }],
  ["pump-coolant", "elapsed_s", { vibration_radial: 1, bearing_temperature: 45 }],
] as const)(
  "a duplicate %s poll preserves an unpublished fresh score without renewing it",
  (asset, key, m) => {
    const send = processor("health-score");
    const poll = (t: number, seconds: number) =>
      send(t * 1000, asset, { ...running, ...m, [key]: seconds });
    const frame = (t: number) =>
      send(t * 1000, press, { ...running, oil_temperature: 45, oil_level: 90 })[
        `health_${asset.replaceAll("-", "_")}`
      ];
    frame(1);
    poll(2, 2);
    poll(10, 10);
    poll(10.5, 10);
    expect(frame(11)).toBe(100);
    poll(18, 18);
    poll(20, 18);
    expect(frame(21)).toBeUndefined();
  },
);

test.each(["repeat", "bad poll", "clock reset"])(
  "OEE needs a verified minute at startup and after a frozen conveyor with a %s",
  (mode) => {
    const send = processor("oee-calc");
    const emitted: Fields[] = [];
    const conveyor = "conveyor-inspect";
    const order =
      mode === "repeat" ? [...stations.filter((a) => a !== conveyor), conveyor] : stations;
    for (let t = 0; t <= 136; t++) {
      for (const asset of order) {
        const belt = asset === conveyor;
        const measured = belt && t > 61 && t < 76 ? 61 : t;
        const row = send(
          t * 1000,
          asset,
          {
            ...running,
            scheduled_time_s: measured,
            time_down_planned_s: Number(belt && mode === "clock reset" && t < 75),
            time_running_s: measured,
            good_count: Math.floor((measured + 15) / 45),
            scrap_count: 0,
            ideal_cycle_time: 45,
          },
          belt && mode === "bad poll" && t === 74 ? { quality: "bad" } : {},
        );
        if (row.timestamp) emitted.push(row);
      }
    }
    expect(emitted.map((row) => row.timestamp)).toEqual([start + 61000, start + 136000]);
    expect(emitted[1]?.good_parts).toBe(1);
    expect(emitted[1]?.parts_per_hour).toBeCloseTo(60);
    expect(emitted[1]?.line_oee).toBeCloseTo(0.75);
  },
);

test("retained conveyor state cannot satisfy the stop delay or prove continuity through a gap", () => {
  const send = processor("stop-tracker");
  const poll = (t: number, scheduled: number, state_label: string) =>
    send(t * 1000, "conveyor-inspect", { ...running, scheduled_time_s: scheduled, state_label });
  poll(0, 0, "running");
  for (let t = 1; t <= 32; t++) expect(poll(t, 1, "starved")).toEqual({});
  const open = poll(33, 33, "down_unplanned");
  expect(open.status).toBe("open");
  poll(34, 33, "down_unplanned");
  poll(35, 33, "down_unplanned");
  expect(poll(36, 36, "running")).toMatchObject({
    status: "closed",
    event_id: open.event_id,
    duration_s: null,
    reason: "unobserved:down_unplanned",
  });
  poll(37, 37, "down_unplanned");
  poll(38, 37, "down_unplanned");
  expect(poll(39, 39, "running")).toMatchObject({ status: "closed", duration_s: 2 });
});

test("the conveyor needs new clock progress after missing readings, counter reset and run rollover", () => {
  const health = processor("health-score");
  const poll = (t: number, scheduled: unknown, run = running) =>
    health(t * 1000, "conveyor-inspect", {
      ...run,
      scheduled_time_s: scheduled,
      vibration_bearing: 1,
      head_pulley_temp: 45,
    }).health_conveyor_inspect;
  expect(poll(0, undefined)).toBeUndefined();
  expect(poll(1, "9.5")).toBeUndefined();
  expect(poll(2, "10")).toBe(100);
  expect(poll(12, { value: 20, quality: "bad" })).toBeUndefined();
  expect(poll(13, 21)).toBeUndefined();
  expect(poll(14, 22)).toBe(100);
  expect(poll(24, 0)).toBeUndefined();
  expect(poll(25, 1)).toBe(100);
  expect(poll(26, 50, next)).toBeUndefined();
  expect(poll(27, 51, next)).toBe(100);
});

test.each(["time_down_planned_s", "time_off_shift_s"])(
  "advancing %s keeps a stationary conveyor observable while scheduled time pauses",
  (counter) => {
    const health = processor("health-score");
    const poll = (ms: number, seconds: number) =>
      health(ms, "conveyor-inspect", {
        ...running,
        scheduled_time_s: 14400,
        [counter]: seconds,
        vibration_bearing: 0,
        head_pulley_temp: 40,
      });
    expect(poll(0, 0)).toEqual({});
    expect(poll(1000, 1).health_conveyor_inspect).toBe(100);
    expect(poll(11000, 1)).toEqual({});
  },
);

test("retained pump health stays unverified from startup through a line restart", () => {
  const send = processor("health-score");
  const pump = { vibration_radial: 1, bearing_temperature: 50, elapsed_s: 100 };
  send(0, press, running);
  expect(send(500, "pump-coolant", pump)).toEqual({});
  send(1000, press, next);
  expect(send(1500, "pump-coolant", pump)).toEqual({});
  expect(send(2500, "pump-coolant", { ...pump, elapsed_s: 101 }).health_min).toBe(100);
});

test("a confirmed reason change splits one stop without inventing a change on missing readings", () => {
  const send = processor("stop-tracker");
  const first = send(0, press, { ...down, stop_reason: "minor_stop" });
  expect(send(500, press, down)).toEqual({});
  expect(send(700, press, { ...down, stop_reason: "none" })).toEqual({});
  const fault = { ...down, stop_reason: "fault" };
  expect(send(1000, press, fault)).toMatchObject({
    status: "closed",
    event_id: first.event_id,
    duration_s: 1,
    reason: "minor_stop",
  });
  const second = send(1500, press, fault);
  expect(second).toMatchObject({ status: "open", started_ms: start + 1000, reason: "fault" });
  expect(send(2000, press, running)).toMatchObject({
    status: "closed",
    event_id: second.event_id,
    duration_s: 1,
    reason: "fault",
  });
});

test.each([air, press, "robot-pack"])(
  "interrupted %s evidence affects only relevant air closures",
  (asset) => {
    const send = processor("correlate");
    send(0, press, running);
    send(500, air, low);
    send(1000, press, down);
    send(1200, asset, {}, { quality: "bad" });
    send(1500, air, { header_pressure: 7 });
    send(1700, press, running);
    const close = send(2000, air, { header_pressure: 7 });
    const interrupted = asset !== "robot-pack";
    expect(close).toMatchObject({
      status: "closed",
      ended_ms: start + 2000,
      duration_s: interrupted ? null : 1,
    });
    expect(String(close.summary).startsWith("unobserved:")).toBe(interrupted);
  },
);

test("the export installs generated scripts in both settings and state with independent registered watermarks", () => {
  const state = new Map<string, string>();
  const installed = analytics2.Processors.filter(
    (p: { FunctionName: string }) => p.FunctionName === "JavaScript processor",
  );
  const names = installed.map((p: { Name: string }) => p.Name);
  expect(names.sort()).toEqual([...scripts.keys()].sort());
  for (const p of installed) {
    const script = scripts.get(p.Name);
    expect(script).toBeDefined();
    expect(p.Config.settings.script).toBe(script);
    expect(p.State.script).toBe(script);
    const count = state.size;
    processor(p.Name, state)(0, p.Name === "correlate" ? press : "cnc-op10", running, {
      asset: press,
      signal: "oil_temperature",
    });
    expect(state.size).toBe(count + 1);
  }
  for (const UniqueName of state.keys()) {
    expect(analytics2.Variables).toContainEqual(
      expect.objectContaining({
        UniqueName,
        IsPersistent: true,
        IsReadWrite: true,
        DBValue: "{}",
        DataType: "STRING",
      }),
    );
  }
});

test.each([-0.00003, 0.00003, -1.2])(
  "trend at %f mm/s/h cannot create a positive wear alert",
  (rate) => {
    const send = processor("forecast");
    let result: Fields = {};
    for (let t = 0; t <= 1200; t += 2) {
      const v = 2 + (rate * t) / 3600;
      result = send(t * 1000, "cnc-op10", {
        ...running,
        vibration_x: v,
        vibration_y: v,
        vibration_z: v,
        tool_wear_pct: 10,
      });
    }
    expect(result.cnc_op10_history_min).toBe(20);
    expect(result.cnc_op10_vibration_trend_per_h).toBe(rate === -1.2 ? rate : undefined);
  },
);
