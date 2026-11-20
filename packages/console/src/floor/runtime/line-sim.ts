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
  const pack = createPackingState();
  const slots = buildToteSlots(init.depth);
  const testBelt = beltOf(belts, "test");
  const washBelt = beltOf(belts, "wash");
  const testStop = () => testBelt?.items.find((i) => i.out && !i.push && i.x >= TEST_STOP - 0.2);
  const robots = init.robots.map((spec) =>
    spec.pack
      ? createRobotMotion(spec, {
          station: ids.packer,
          pending: () => !!testStop(),
          placeAt: () => slotTip(slots, Math.max(0, pack.count)),
          canPlace: () => canPlace(pack, slots.length),
          onPick: () => {
            const stop = testStop();
            if (testBelt && stop) testBelt.items.splice(testBelt.items.indexOf(stop), 1);
          },
          onPlace: () => placed(pack, slots.length),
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
  for (const r of sim.robots) resetRobot(r);
  resetPressCell(sim.press);
  resetPacking(sim.pack);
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
  const jump = countJump(sim.readings, next);
  sim.readings.clear();
  for (const [id, st] of next) sim.readings.set(id, st);
  if (jump) resyncLine(sim);
  return jump;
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
    packer: feed.station(ids.packer),
    amrMoving: feed.num(ids.amr, "running") > 0,
  };
  stepPacking(pack, dt, t, packing, sim.slots.length, still);
  for (const r of sim.robots) {
    const own = feed.station(r.hooks.station);
    const nest = r.hooks.nest ? feed.station(r.hooks.nest) : undefined;
    const readings = { own, nest, halted: own?.state === "down_unplanned" };
    stepRobotMotion(r, dt, readings, still, sim.introDone);
  }
  const feedBelt = beltOf(sim.belts, "feed");
  const testBelt = beltOf(sim.belts, "test");
  if (feedBelt && testBelt) stepTransfer(press, dt, inputs, feedBelt, testBelt);
}
