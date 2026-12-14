import { expect, test } from "bun:test";
import { calculateOEE, type MiravoTemplate } from "@miravo/shared";
import { fixture } from "./line-fixture.ts";
import { resolveState } from "./runtime.ts";

function value(engine: ReturnType<typeof fixture>, id: string, name: string) {
  return engine.runtime.getAssets().get(id)?.members.get(name)?.value;
}
function ticks(engine: ReturnType<typeof fixture>, n: number) {
  for (let i = 0; i < n; i++) engine.scheduler.tick();
}
function signals(engine: ReturnType<typeof fixture>) {
  return ["a", "b", "c"].map((id) =>
    Object.fromEntries(
      [...(engine.runtime.getAssets().get(id)?.members ?? [])]
        .filter(([name]) => name !== "run_id")
        .map(([name, m]) => [name, m.value]),
    ),
  );
}

test("injected signals follow the tick delta path", () => {
  const e = fixture();
  const observed: { memberName: string; value: number | string | boolean }[] = [];
  e.bus.on("tick:complete", (event) =>
    observed.push(...event.delta.memberChanged.filter((m) => m.assetId === "c")),
  );
  ticks(e, 10);
  expect(observed).toContainEqual(expect.objectContaining({ memberName: "good_count", value: 1 }));
  expect(observed).toContainEqual(
    expect.objectContaining({ memberName: "time_running_s", value: 10 }),
  );
});

test("published-only OEE after a deterministic two-hour run", () => {
  const e = fixture();
  ticks(e, 20);
  e.runtime.triggerFault("b", "stop");
  ticks(e, 30);
  e.runtime.clearFault("b", "stop");
  ticks(e, 7150);
  expect(value(e, "c", "good_count")).toBe(717);
  expect(value(e, "c", "scrap_count")).toBe(0);
  expect(value(e, "c", "time_running_s")).toBe(7180);
  expect(value(e, "c", "time_starved_s")).toBe(20);
  expect(value(e, "c", "scheduled_time_s")).toBe(7200);
  expect(
    calculateOEE({
      time_running_s: Number(value(e, "c", "time_running_s")),
      scheduled_time_s: Number(value(e, "c", "scheduled_time_s")),
      good_count: Number(value(e, "c", "good_count")),
      scrap_count: Number(value(e, "c", "scrap_count")),
      ideal_cycle_time: Number(value(e, "c", "ideal_cycle_time")),
    }),
  ).toEqual({
    availability: 7180 / 7200,
    performance: 7170 / 7180,
    quality: 1,
    oee: (7180 / 7200) * (7170 / 7180),
  });
});

test("precedence table", () => {
  const input = { scheduled: false, planned: "break", fault: "stop", blocked: true, starved: true };
  expect(resolveState(input)).toEqual({ state: "off_shift", reason: "off_shift" });
  input.scheduled = true;
  expect(resolveState(input).state).toBe("down_planned");
  input.planned = "";
  expect(resolveState(input).state).toBe("down_unplanned");
  input.fault = "";
  expect(resolveState(input).state).toBe("blocked");
  input.blocked = false;
  expect(resolveState(input).state).toBe("starved");
  input.starved = false;
  expect(resolveState(input)).toEqual({ state: "running", reason: "" });
});
test("material is conserved at every tick over two hours including scrap", () => {
  const e = fixture(1, false, undefined, 0.2);
  for (let i = 0; i < 7200; i++) {
    e.scheduler.tick();
    for (const inventory of e.runtime.lines.inventory())
      expect(inventory.sourceOut).toBe(
        inventory.scrap + inventory.sinkIn + inventory.buffers + inventory.inProcess,
      );
  }
  expect(value(e, "c", "good_count")).toBeGreaterThan(300);
});
test("declaration order and acceleration do not affect station signals", () => {
  const normal = fixture();
  const reverse = fixture(1, true);
  const fast = fixture(60);
  ticks(normal, 3600);
  ticks(reverse, 3600);
  ticks(fast, 60);
  expect(signals(reverse)).toEqual(signals(normal));
  expect(signals(fast)).toEqual(signals(normal));
  expect(value(normal, "c", "good_count")).toBe(360);
  expect(value(normal, "c", "time_running_s")).toBe(3600);
});
test("scrap draws are invariant across declaration order and acceleration", () => {
  const normal = fixture(1, false, undefined, 0.2);
  const reverse = fixture(1, true, undefined, 0.2);
  const fast = fixture(60, false, undefined, 0.2);
  ticks(normal, 3600);
  ticks(reverse, 3600);
  ticks(fast, 60);
  expect(signals(reverse)).toEqual(signals(normal));
  expect(signals(fast)).toEqual(signals(normal));
});

test("stop on station two fills upstream and drains downstream; exact sink deficit", () => {
  const baseline = fixture();
  const stopped = fixture();
  ticks(baseline, 20);
  ticks(stopped, 20);
  stopped.runtime.triggerFault("b", "stop");
  ticks(baseline, 30);
  ticks(stopped, 30);
  expect(value(stopped, "a", "state_label")).toBe("blocked");
  expect(value(stopped, "b", "state_label")).toBe("down_unplanned");
  expect(value(stopped, "c", "state_label")).toBe("starved");
  expect(value(stopped, "a", "run_command")).toBe(false);
  expect(value(stopped, "a", "motor_speed")).toBe(0);
  expect(value(stopped, "b", "motor_speed")).toBe(0);
  expect(value(stopped, "b", "stop_reason")).toBe("stop");
  expect(value(stopped, "c", "good_count")).toBe(3);
  stopped.runtime.clearFault("b", "stop");
  ticks(baseline, 50);
  ticks(stopped, 50);
  expect(value(baseline, "c", "good_count")).toBe(10);
  expect(value(stopped, "c", "good_count")).toBe(7);
});
test("manual stop overrides automatic gating and resumes interrupted work", () => {
  const e = fixture();
  ticks(e, 5);
  e.runtime.setMemberValue("b", "run_command", false);
  ticks(e, 10);
  expect(value(e, "b", "stop_reason")).toBe("manual_stop");
  expect(value(e, "b", "good_count")).toBe(0);
  e.runtime.setMemberValue("b", "run_command", true);
  ticks(e, 5);
  expect(value(e, "b", "good_count")).toBe(1);
  expect(value(e, "b", "actual_cycle_time")).toBe(20);
  expect(value(e, "b", "run_command")).toBe(true);
});
test("derate doubles effective cycle and scrap leaves the line", () => {
  const e = fixture();
  e.runtime.triggerFault("a", "slow");
  e.runtime.triggerFault("b", "scrap");
  ticks(e, 40);
  expect(value(e, "a", "good_count")).toBe(2);
  expect(value(e, "a", "actual_cycle_time")).toBe(20);
  expect(value(e, "b", "good_count")).toBe(0);
  expect(value(e, "b", "scrap_count")).toBe(2);
});
test("lifecycle scrap addition clamps and no zero-scrap RNG draws", () => {
  const zero = fixture();
  const reference = fixture();
  zero.runtime.lines.step(100, 100, []);
  expect(zero.runtime.getAssetRng("a")?.next()).toBe(reference.runtime.getAssetRng("a")?.next());
  const e = fixture();
  const rng = e.runtime.getAssetRng("a");
  if (!rng) throw new Error("Missing station RNG");
  const node = e.runtime.getAssets().get("a");
  if (!node) throw new Error("Missing station");
  node.lifecycleStage = "worn";
  e.runtime.lines.step(30, 30, []);
  expect(value(e, "a", "scrap_count")).toBe(3);
  expect(value(e, "a", "good_count")).toBe(0);
  expect(value(e, "b", "good_count")).toBe(1);
});

test("injected definitions are appended and never leak to utility instances", () => {
  const e = fixture();
  const utility = e.runtime.spawn("machine", 1)[0];
  expect(utility?.memberDefs.has("good_count")).toBe(false);
  expect([...(e.runtime.getAssets().get("a")?.memberDefs.keys() ?? [])].slice(0, 2)).toEqual([
    "run_command",
    "temperature",
  ]);
  expect(e.runtime.getModel("machine")?.memberDefs.has("good_count")).toBe(false);
  const old = value(e, "a", "run_id");
  ticks(e, 20);
  e.runtime.lines.reset();
  expect(value(e, "a", "good_count")).toBe(0);
  expect(value(e, "a", "run_id")).not.toBe(old);
});
test("shift, break and per-station part-count changeover boundaries", () => {
  const shifts: MiravoTemplate["shifts"] = {
    start: "mon 06:00",
    timezone_offset_h: 0,
    pattern: [
      { days: ["mon"], start: "06:00", end: "06:03", breaks: [{ start: "06:01", minutes: 0.5 }] },
    ],
    changeovers: [{ station: "a", every_parts: 2, minutes: 0.5 }],
  };
  const e = fixture(1, false, shifts);
  ticks(e, 20);
  expect(value(e, "a", "stop_reason")).toBe("changeover");
  ticks(e, 40);
  expect(value(e, "b", "stop_reason")).toBe("break");
  ticks(e, 30);
  expect(value(e, "b", "state_label")).toBe("running");
  ticks(e, 100);
  expect(value(e, "a", "state_label")).toBe("off_shift");
  expect(value(e, "a", "scheduled_time_s")).toBe(150);
  expect(value(e, "a", "time_off_shift_s")).toBe(10);
  expect(value(e, "b", "time_down_planned_s")).toBe(30);
  const coarse = fixture(1, false, shifts);
  coarse.runtime.lines.step(190, 190, []);
  expect(coarse.runtime.lines.summary()).toEqual(e.runtime.lines.summary());
  for (const id of ["a", "b", "c"]) {
    for (const member of [
      "scheduled_time_s",
      "time_running_s",
      "time_down_planned_s",
      "time_off_shift_s",
      "time_starved_s",
      "time_blocked_s",
    ])
      expect(value(coarse, id, member)).toBe(value(e, id, member));
  }
});

test("changeover resets restart the listed members from their initial value", () => {
  const shifts = (resets: string[]): MiravoTemplate["shifts"] => ({
    start: "mon 06:00",
    timezone_offset_h: 0,
    pattern: [{ days: ["mon"], start: "06:00", end: "07:00", breaks: [] }],
    changeovers: [{ station: "a", every_parts: 3, minutes: 1, resets }],
  });
  const e = fixture(1, false, shifts(["wear"]), 0, [10.1, 10, 10]);
  let before = 0;
  while (value(e, "a", "stop_reason") !== "changeover") {
    before = Number(value(e, "a", "wear"));
    ticks(e, 1);
  }
  expect(e.runtime.getAsset("a")?.members.get("wear")?.timestamp).toBeCloseTo(30.3, 8);
  ticks(e, 2);
  expect(before).toBeGreaterThan(25);
  expect(value(e, "a", "wear")).toBe(0);
  ticks(e, 70);
  expect(value(e, "a", "state_label")).toBe("running");
  expect(Number(value(e, "a", "wear"))).toBeLessThan(before);
});

test("minor stops interrupt processing at the configured rate and survive acceleration", () => {
  const stops = { minor_stops: { rate_per_hour: 30, mean_s: 20 } };
  const run = (multiplier: number) => {
    const e = fixture(multiplier, false, undefined, 0, [10, 10, 10], undefined, 0, stops);
    let episodes = 0;
    let previous = "";
    for (let t = 0; t < 7200; t += multiplier) {
      ticks(e, 1);
      const reason = String(value(e, "a", "stop_reason"));
      if (reason === "minor_stop" && previous !== "minor_stop") episodes++;
      previous = reason;
    }
    return { e, episodes };
  };
  const { e, episodes } = run(1);
  const down = Number(value(e, "a", "time_down_unplanned_s"));
  expect(episodes).toBeGreaterThanOrEqual(35);
  expect(episodes).toBeLessThanOrEqual(85);
  expect(down / episodes).toBeGreaterThan(12);
  expect(down / episodes).toBeLessThan(30);
  expect(value(e, "b", "time_down_unplanned_s")).toBe(0);
  expect(value(run(10).e, "a", "time_down_unplanned_s")).toBe(down);
});
