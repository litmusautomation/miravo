import { depthOf } from "../../kit/iso";
import type { Vec3 } from "../../kit/types";
import {
  type BeltState,
  beltClear,
  createBelt,
  dropOn,
  EYE_AT,
  PITCH,
  PUSH_X,
  rejectOffset,
  TEST_STOP,
} from "../../runtime/belts";
import { createBeltsRender, readBeltGeoms } from "../../runtime/belts-render";
import { $, setAttr } from "../../runtime/dom";
import type { FloorFeed } from "../../runtime/feed";
import { clamp01, ease } from "../../runtime/math";
import {
  buildToteSlots,
  createPackingState,
  type PackingState,
  slotTip,
} from "../../runtime/packing";
import { createPackingRender } from "../../runtime/packing-render";
import { createPressCellState, FEED_END, PRESSED_H, RAM_FULL } from "../../runtime/press-cell";
import { createPressRender } from "../../runtime/press-render";
import { arc, createRobotMotion } from "../../runtime/robot-motion";
import { createRobotRender } from "../../runtime/robot-render";
import type { FloorScene } from "../../runtime/scene";
import type { DetroitIds } from "./assets";
import { pack, transfer } from "./scene";

export function cycle(feed: FloorFeed, id: string) {
  let progress = -1;
  return (dt: number, still: boolean) => {
    if (progress >= 0 && dt === 0) return progress;
    const running = feed.station(id)?.state === "running";
    const target = clamp01(feed.num(id, "cycle_progress"));
    if (!running) {
      if (!feed.num(id, "cycle_input_units")) progress = -1;
      else if (progress < 0) progress = target;
    } else if (progress < 0 || target < progress) progress = target;
    else progress = ease(progress, target, dt, 0.2, still);
    return progress;
  };
}

export function armPose(spec: typeof transfer | typeof pack, progress: number, place: Vec3) {
  if (progress < 0) return { tip: spec.home, holding: false };
  const tip =
    progress < 0.25
      ? arc(spec, spec.home, spec.pick, 3, progress * 4)
      : progress < 0.75
        ? arc(spec, spec.pick, place, 14, (progress - 0.25) * 2)
        : arc(spec, place, spec.home, 2, (progress - 0.75) * 4);
  return { tip, holding: progress >= 0.25 && progress < 0.75 };
}

export function createOutput(feed: FloorFeed, ids: DetroitIds, tote: PackingState) {
  const inspect = cycle(feed, ids.inspect);
  let serial: string | undefined;
  let previous = 0;
  let rechecking = false;
  let exit = 1;
  let rejected = false;
  return (belt: BeltState, dt: number, still: boolean) => {
    tote.count = (feed.station(ids.pack)?.good ?? 0) % tote.capacity;
    const station = feed.station(ids.inspect);
    const current = feed.text(ids.inspect, "serial_id");
    const progress = feed.num(ids.inspect, "cycle_progress");
    if (!current || current !== serial) rechecking = false;
    else if (progress < previous) rechecking = true;
    serial = current;
    previous = progress;
    const phase = inspect(dt, still);
    belt.items.length = 0;
    if (station) {
      if (station.scrap < belt.scrap || station.good < belt.good) exit = 1;
      else if (belt.scrap >= 0 && (station.scrap > belt.scrap || station.good > belt.good)) {
        rejected = station.scrap > belt.scrap;
        exit = 0;
      }
      belt.good = station.good;
      belt.scrap = station.scrap;
    }
    exit = still ? 1 : clamp01(exit + dt / 1.1);
    if (exit < 1) {
      const x = rejected ? PUSH_X : TEST_STOP;
      const travel = rejected ? clamp01(exit / 0.3) : exit;
      belt.items.push({
        x: EYE_AT + (x - EYE_AT) * travel,
        push: rejected ? exit : 0,
        out: !rejected,
      });
    }
    tote.pusher.ext = rejected ? rejectOffset(exit) * clamp01((1 - exit) / 0.25) : 0;
    if (phase >= 0) {
      const x = rechecking ? EYE_AT : 87 + (EYE_AT - 87) * clamp01(phase * 2);
      if (beltClear(belt, x)) dropOn(belt, x);
    }
    return station && rejected && exit < 1 ? station.scrap - 1 : station?.scrap;
  };
}

export function createProduction(
  scene: FloorScene<DetroitIds>,
  shake: Parameters<typeof createPressRender>[2],
) {
  const { svg, ids, feed, P } = scene;
  const belts = readBeltGeoms(svg).map((geom) => createBelt(geom, { test: ids.inspect }));
  const beltRender = createBeltsRender(scene, belts);
  const press = createPressCellState();
  const pressRender = createPressRender(scene, press, shake);
  const slots = buildToteSlots((p) => depthOf(p, P));
  const tote = createPackingState(slots.length);
  tote.count = 0;
  const packing = createPackingRender(scene, tote, slots);
  const stamp = cycle(feed, ids.press);
  const output = createOutput(feed, ids, tote);
  const nest = $(svg, `[data-asset="${ids.finish}"] [data-nest]`);
  const toteTip = () => slotTip(slots, tote.count);
  const arms = ([transfer, pack] as const).map((spec) => {
    const station = spec === transfer ? ids.transfer : ids.pack;
    const placeAt = spec === pack ? toteTip : () => transfer.place;
    const motion = createRobotMotion(spec, { station, placeAt });
    const render = createRobotRender(scene, motion, belts);
    const phase = cycle(feed, station);
    return { spec, phase, render, placeAt, state: motion.state };
  });
  return (dt: number, t: number, still: boolean) => {
    const p = stamp(dt, still);
    press.ram = p < 0 ? 0 : feed.num(ids.press, "ram_position");
    press.die.has = p >= 0.2 && p < 0.915;
    press.die.h = (
      p > 0.65 ? PRESSED_H : 5 - (5 - PRESSED_H) * clamp01(press.ram / RAM_FULL)
    ).toFixed(2);
    press.loader.phase = p >= 0.08 && p < 0.2 ? "push" : "idle";
    press.loader.x = -FEED_END * clamp01(Math.min((p - 0.08) / 0.12, (0.27 - p) / 0.07));
    press.loader.lead = p >= 0.06 && p < 0.1;
    press.unloader.phase = p >= 0.915 && p < 0.95 ? "push" : "idle";
    press.unloader.x = 50.9 * clamp01(Math.min((p - 0.895) / 0.055, (1 - p) / 0.05));
    press.unloader.z = press.unloader.phase === "push" ? 0 : 6;
    press.chute.x = p >= 0.95 ? 32 + (51 * (p - 0.95)) / 0.05 : null;
    pressRender.draw(t);
    let scrap: number | undefined;
    for (const belt of belts) {
      if (belt.id === "feed") {
        belt.items.length = 0;
        if (p >= 0 && p < 0.08)
          dropOn(belt, transfer.place[0] + ((FEED_END - transfer.place[0]) * p) / 0.08);
        belt.phase = (clamp01(p / 0.08) * (FEED_END - transfer.place[0])) % PITCH;
      } else {
        scrap = output(belt, dt, still);
        if (!still && feed.station(ids.inspect)?.state === "running")
          belt.phase =
            (belt.phase +
              (dt * feed.num(ids.inspect, "speed_feedback") * (belt.x1 - belt.x0)) /
                feed.param(ids.inspect, "belt_length_m", 10)) %
            PITCH;
      }
    }
    for (const { spec, phase, state, render, placeAt } of arms) {
      const progress = phase(dt, still);
      const beforePick = progress >= 0 && progress < 0.25;
      const released = progress >= 0.75;
      if (spec === transfer) {
        setAttr(nest, "data-on", beforePick ? "" : null);
        const infeed = belts.find((b) => b.id === "feed");
        if (released && infeed) dropOn(infeed, transfer.place[0]);
      } else {
        const conveyor = belts.find((b) => b.id === "test");
        if (beforePick && conveyor && !conveyor.items.some((item) => item.out))
          dropOn(conveyor, TEST_STOP);
      }
      if (state.t !== progress || state.dirty) {
        const pose = armPose(spec, progress, placeAt());
        state.t = progress;
        state.tip = pose.tip;
        state.holding = pose.holding;
        state.step = progress < 0 ? -1 : 0;
        state.dirty = true;
        render.draw();
      }
    }
    packing.draw(scrap, [], t, still);
    return beltRender.draw(t);
  };
}
