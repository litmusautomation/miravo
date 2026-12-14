import { expect, test } from "bun:test";
import { boot } from "./campaign";
import { observe } from "./wear";
import { epoch, History, loadForecast, onset, type Reading, replay, service } from "./wear-score";

const sample: Reading = {
  run_id: "fixture",
  state_label: "running",
  product_id: 1,
  spindle_load: 18,
  vibration_x: 3,
  vibration_y: 3,
  vibration_z: 3,
  bearing_temp: 54,
  tool_wear_pct: 1,
};

test("Detroit replay keeps run identity and feeds only fresh OP20 measurements to the installed processor", async () => {
  const forecast = await loadForecast();
  const { engine, tick } = await boot(12781);
  try {
    for (let second = 1; second <= 65; second++) tick();
    const frame = observe(engine, 65);
    const m = frame["cnc-op20"];
    expect(frame["cnc-op10"].run_id).toBe(m.run_id);
    const axes = ["x", "y", "z"].map((axis) =>
      Number(engine.graph.getNode("cnc-op20")?.members.get(`vibration_${axis}`)?.value),
    );
    expect(m.state_label).toBe("running");
    const predict = replay(forecast.script);
    expect(predict(65, frame)).toMatchObject({
      timestamp: epoch + 65000,
      cnc_op20_history_min: 0,
      cnc_op20_vibration_rms: expect.closeTo(Math.hypot(...axes) / Math.sqrt(3), 3),
    });
    expect(observe(engine, 68)["cnc-op20"].vibration_x).toBeNull();
    expect(predict(95, observe(engine, 95))).toEqual({});
  } finally {
    engine.scheduler.stop();
  }
});

test("OP10 publication while OP20 is idle delays a qualified OP20 trend until the shared timer expires", async () => {
  const predict = replay((await loadForecast()).script);
  const history = new History();
  for (let second = 0; second <= 1830; second++) {
    const v = 1 + second / 3600;
    const running = { ...sample, vibration_x: v, vibration_y: v, vibration_z: v };
    const finish = second >= 1800 && second < 1805 ? { ...running, state_label: "idle" } : running;
    const out = predict(second, { "cnc-op10": running, "cnc-op20": finish });
    history.observe(second, finish, out);
    if (second === 1800) {
      expect(out).toMatchObject({ cnc_op10_vibration_trend_per_h: expect.closeTo(1, 3) });
      expect(out.cnc_op20_history_min).toBeUndefined();
    }
    if (second === 1805) expect(out).toEqual({});
    if (second === 1830) {
      expect(out.cnc_op20_vibration_trend_per_h).toBeCloseTo(1, 3);
      for (const cnc of ["cnc_op10", "cnc_op20"]) {
        expect(out).not.toHaveProperty(`${cnc}_bearing_hours_to_limit`);
        expect(out).not.toHaveProperty(`${cnc}_tool_hours_to_change`);
      }
    }
  }
  expect(history.report(true).during).toMatchObject({
    publications: 1,
    trendAt: 1830,
    thresholdAt: null,
  });
});

test("score the first matched warning only, excluding incomplete, off-load, stale and post-service evidence", () => {
  const history = new History();
  const warning = (second: number) => ({
    timestamp: epoch + second * 1000,
    cnc_op20_history_min: 25,
    cnc_op20_vibration_trend_per_h: 0.4,
  });
  history.observe(onset - 1, sample, warning(onset - 1));
  history.observe(onset, { ...sample, spindle_load: 65 }, warning(onset));
  history.observe(onset + 1, { ...sample, vibration_y: null }, warning(onset + 1));
  history.observe(onset + 2, { ...sample, vibration_z: 0 }, warning(onset));
  history.observe(service - 60, sample, {});
  history.observe(service - 20, sample, warning(service - 20));
  history.observe(service - 10, sample, warning(service - 10));
  history.observe(service, sample, warning(service));
  const report = history.report(true);
  expect(report.during.samples).toBe(4);
  expect(report.after.samples).toBe(1);
  expect(report.threshold.leadSeconds).toBe(60);
  expect(report.forecast).toEqual({ miss: false, falseAlert: null, leadSeconds: 20 });
  expect(history.report(false).forecast).toEqual({
    miss: null,
    falseAlert: true,
    leadSeconds: null,
  });
});

test("lack of comparable load is unscored; trend abstention with eligible measurements is a miss", () => {
  const history = new History();
  history.observe(onset, { ...sample, state_label: "blocked" }, {});
  expect(history.report(true).forecast.miss).toBeNull();
  history.observe(onset + 1, sample, {});
  expect(history.report(true).forecast.miss).toBe(true);
  expect(history.report(true).postMinusDuringRmsMmPerS).toBeNull();
  history.observe(service, { ...sample, vibration_x: 1, vibration_y: 1, vibration_z: 1 }, {});
  expect(history.report(true).postMinusDuringRmsMmPerS).toBeCloseTo(-2);
  expect(history.report(false).forecast.falseAlert).toBe(false);
  expect(history.report(false).threshold.falseAlert).toBe(true);
});
