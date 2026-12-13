import type { RobotSpec } from "@/floor/kit/types";
import type { SmartFactoryIds } from "@/floor/layouts/smart-factory/assets";
import {
  type BeltGeom,
  type BeltState,
  beltOf,
  countJump,
  createBelt,
  stepBelts,
  TEST_STOP,
} from "./belts";
import type { FloorFeed, StationReading } from "./feed";
import {
  buildToteSlots,
  canPlace,
  createPackingState,
  type PackingState,
  placed,
  resetPacking,
  slotTip,
  stepPacking,
  type ToteSlot,
  toteFloorZ,
} from "./packing";
import {
  createPressCellState,
  type PressCellState,
  resetPressCell,
  stepPressStroke,
  stepTransfer,
} from "./press-cell";
import { createRobotMotion, type RobotMotion, resetRobot, stepRobotMotion } from "./robot-motion";

interface LineSim {
  readonly ids: SmartFactoryIds;
  readonly belts: BeltState[];
  readonly press: PressCellState;
  readonly pack: PackingState;
  readonly slots: readonly ToteSlot[];
  readonly robots: readonly RobotMotion[];
  readonly readings: Map<string, StationReading>;
  introDone: boolean;
}

interface LineSimInit {
  readonly ids: SmartFactoryIds;
  readonly robots: readonly RobotSpec[];
  readonly belts: readonly BeltGeom[];
  readonly depth: (p: readonly [number, number, number]) => number;
}

export function createLineSim(init: LineSimInit): LineSim {
  const { ids } = init;
  const belts = init.belts.map((g) => createBelt(g, ids));
  const press = createPressCellState();
  const slots = buildToteSlots(init.depth);
  const pack = createPackingState(slots.length);
  const testBelt = beltOf(belts, "test");
  const washBelt = beltOf(belts, "wash");
  const testStop = () => testBelt?.items.find((i) => i.out && !i.push && i.x >= TEST_STOP - 0.2);
  const robots = init.robots.map((spec) =>
    spec.pack
      ? createRobotMotion(spec, {
          station: ids.packer,
          pending: () => !!testStop(),
          placeAt: () => slotTip(slots, Math.max(0, pack.count) % pack.capacity),
          canPlace: () => canPlace(pack),
          onPick: () => {
            const stop = testStop();
            if (testBelt && stop) testBelt.items.splice(testBelt.items.indexOf(stop), 1);
          },
          onPlace: () => placed(pack),
          floorAt: (x, y) => toteFloorZ(pack, x, y),
        })
      : createRobotMotion(spec, { station: ids.robot, nest: ids.cnc, belt: washBelt }),
  );
  return { ids, belts, press, pack, slots, robots, readings: new Map(), introDone: true };
}

export function resyncLine(sim: LineSim): void {
  for (const b of sim.belts) {
    b.items = [];
    b.good = b.scrap = -1;
  }
  for (const r of sim.robots) if (!r.spec.pack) resetRobot(r);
  resetPressCell(sim.press);
  resetPacker(sim, true);
}

function resetPacker(sim: LineSim, resetTrip: boolean): void {
  resetPacking(sim.pack, resetTrip);
  const arm = sim.robots.find((r) => r.spec.pack);
  if (arm) Object.assign(arm.state, createRobotMotion(arm.spec, arm.hooks).state);
}

const stationIds = (ids: SmartFactoryIds): readonly string[] => [
  ids.cnc,
  ids.robot,
  ids.wash,
  ids.press,
  ids.test,
  ids.packer,
];

function detectJump(sim: LineSim, feed: FloorFeed): boolean {
  const next = new Map<string, StationReading>();
  for (const id of stationIds(sim.ids)) {
    const st = feed.station(id);
    if (st) next.set(id, st);
  }
  const previous = sim.readings.get(sim.ids.packer);
  const current = next.get(sim.ids.packer);
  const jump =
    (previous && current && current.good < previous.good) || countJump(sim.readings, next);
  sim.readings.clear();
  for (const [id, st] of next) sim.readings.set(id, st);
  if (jump) resyncLine(sim);
  return jump;
}

function reconcileDispatch(sim: LineSim, feed: FloorFeed, packer: StationReading | undefined) {
  const { ids, pack } = sim;
  const completed = feed.num(ids.amr, "pick_count", -1);
  const started = feed.num(ids.amr, "dispatched_totes", -1);
  const tracked = started >= 0 || pack.dispatchedTotes >= 0;
  const reading = feed.num(ids.amr, "committed_parts", tracked ? -1 : pack.committedParts);
  const paired = (reading === 0 && started === 0) || (reading > 0 && started > 0);
  if (tracked && (!paired || completed < 0 || completed > started))
    return { packer: undefined, committedParts: pack.committedParts, tracked };
  const capacity = feed.param(ids.amr, "parts_per_tote", pack.capacity);
  const resized = Number.isInteger(capacity) && capacity > 0 && capacity !== pack.capacity;
  if (resized) pack.capacity = capacity;
  const firstPair = tracked && pack.dispatchedTotes < 0;
  if (firstPair && pack.count >= 0) resetPacker(sim, false);
  const initial = pack.count < 0;
  const beyondPacker = !packer || reading > packer.good;
  if (tracked && initial && beyondPacker)
    return { packer: undefined, committedParts: pack.committedParts, tracked };
  const waiting =
    tracked &&
    !initial &&
    reading > pack.committedParts &&
    (started <= pack.dispatchedTotes || beyondPacker);
  const committedParts =
    !waiting && Number.isInteger(reading) && reading >= 0 ? reading : pack.committedParts;
  const dispatched = committedParts - pack.committedParts;
  const ahead = packer && dispatched > 0 && committedParts > packer.good;
  const totes = tracked ? started - pack.dispatchedTotes : Math.ceil(dispatched / pack.capacity);
  if (dispatched < 0) resetPacker(sim, true);
  if (initial || dispatched < 0) {
    pack.reserved = tracked && committedParts > 0 ? Math.max(0, started - completed) : 0;
    pack.dispatchedTotes = started;
  } else if (dispatched > 0 && !ahead) {
    pack.reserved += totes;
    pack.dispatchedTotes = started;
  }
  if (resized || ahead || (!initial && dispatched > 0 && dispatched !== totes * pack.capacity))
    resetPacker(sim, false);
  return { packer, committedParts, tracked };
}

export function stepLine(
  sim: LineSim,
  feed: FloorFeed,
  dt: number,
  t: number,
  still: boolean,
): void {
  const { ids, press, pack } = sim;
  detectJump(sim, feed);
  const packer = feed.station(ids.packer);
  const dispatch = reconcileDispatch(sim, feed, packer);
  const simSpeed = feed.simSpeed();
  const inputs = {
    simSpeed,
    phase: Math.round(feed.num(ids.press, "press_phase")),
    pressGood: feed.station(ids.press)?.good,
    still,
  };
  stepPressStroke(press, dt, inputs);
  const slip = still ? 0.85 : 0.6 + 0.4 * Math.abs(Math.sin(t * 4));
  const pace = (id: string): number => (feed.faults(id).includes("belt_slip") ? slip : 1);
  stepBelts(sim.belts, dt, (id) => feed.station(id), still, pace);
  const packing = {
    test: feed.station(ids.test),
    ...dispatch,
    mobile: feed.param(ids.amr, "mobile", 1) === 1,
    running: feed.num(ids.amr, "running") > 0,
  };
  stepPacking(pack, dt, t, packing, still);
  for (const r of sim.robots) {
    const own = r.spec.pack ? dispatch.packer : feed.station(r.hooks.station);
    const nest = r.hooks.nest ? feed.station(r.hooks.nest) : undefined;
    const readings = { own, nest, halted: own?.state === "down_unplanned" };
    stepRobotMotion(r, dt, readings, still, sim.introDone);
  }
  const feedBelt = beltOf(sim.belts, "feed");
  const testBelt = beltOf(sim.belts, "test");
  if (feedBelt && testBelt) stepTransfer(press, dt, inputs, feedBelt, testBelt);
}
