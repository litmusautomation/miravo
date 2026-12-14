import { feedSvg } from "../src/floor/geometry/feed";
import { inspectionSvg } from "../src/floor/geometry/inspection";
import { washSvg } from "../src/floor/geometry/wash";
import { kitFor } from "../src/floor/kit/kit";
import type { SmartFactoryIds } from "../src/floor/layouts/smart-factory/assets";
import { P, ROBOTS as SCENE_ROBOTS } from "../src/floor/layouts/smart-factory/scene";
import type { BeltGeom } from "../src/floor/runtime/belts";
import type { BufferReading, FloorFeed, StationReading } from "../src/floor/runtime/feed";
import { createLineSim, stepLine } from "../src/floor/runtime/line-sim";

export const IDS: SmartFactoryIds = {
  cnc: "mill-7",
  robot: "arm-4",
  wash: "washer-2",
  press: "stamper-1",
  test: "gauge-9",
  packer: "arm-5",
  chiller: "chill-1",
  comp: "air-1",
  receiver: "header-1",
  pump: "pump-3",
  amr: "cart-6",
};

const BELT_ATTRS =
  /data-belt="(\w+)" data-x0="([-\d.]+)" data-x1="([-\d.]+)" data-y0="([-\d.]+)" data-y1="([-\d.]+)" data-z="([-\d.]+)"/g;

export const BELTS: readonly BeltGeom[] = (() => {
  const K = kitFor(P);
  const svg = washSvg(K, IDS.wash, IDS.robot) + feedSvg(K) + inspectionSvg(K, IDS.test, IDS.packer);
  return [...svg.matchAll(BELT_ATTRS)].map(([, id = "", x0, x1, y0, y1, z]) => ({
    id,
    x0: Number(x0),
    x1: Number(x1),
    y0: Number(y0),
    y1: Number(y1),
    z: Number(z),
  }));
})();

export const ROBOTS = SCENE_ROBOTS;

export class FakeFeed implements FloorFeed {
  readonly members = new Map<string, number>();
  readonly stations = new Map<string, StationReading>();
  speed = 1;
  state = "running";
  time = 0;
  faultList = new Map<string, readonly string[]>();
  qualityList = new Map<string, readonly string[]>();
  bufferList: readonly BufferReading[] = [];
  readonly texts = new Map<string, string>();
  value(assetId: string, member: string) {
    return this.members.get(`${assetId}/${member}`) ?? this.text(assetId, member);
  }
  num(assetId: string, member: string, fallback = 0): number {
    return this.members.get(`${assetId}/${member}`) ?? fallback;
  }
  readonly params = new Map<string, number>();
  param(assetId: string, name: string, fallback = 0): number {
    return this.params.get(`${assetId}/${name}`) ?? fallback;
  }
  text(assetId: string, member: string): string | undefined {
    return this.texts.get(`${assetId}/${member}`);
  }
  station(id: string): StationReading | undefined {
    return this.stations.get(id);
  }
  buffers(): readonly BufferReading[] {
    return this.bufferList;
  }
  faults(id: string): readonly string[] {
    return this.faultList.get(id) ?? [];
  }
  qualityFaults(id: string): readonly string[] {
    return this.qualityList.get(id) ?? [];
  }
  engineState(): string {
    return this.state;
  }
  simSpeed(): number {
    return this.speed;
  }
  simTime(): number {
    return this.time;
  }
  set(id: string, st: Partial<StationReading>): void {
    const was = this.stations.get(id) ?? { state: "running", good: 0, scrap: 0 };
    this.stations.set(id, { ...was, ...st });
  }
}

export interface Plant {
  readonly sim: ReturnType<typeof createLineSim>;
  readonly feed: FakeFeed;
  t: number;
  forcePhase: number | undefined;
  run(seconds: number, each?: () => void): void;
}

export function createPlant(opts: { speed: number; periodSimS?: number }): Plant {
  const feed = new FakeFeed();
  feed.speed = opts.speed;
  const period = opts.periodSimS ?? 12;
  const offsets: readonly (readonly [string, number])[] = [
    [IDS.cnc, 0],
    [IDS.robot, 2],
    [IDS.wash, 4],
    [IDS.press, 8],
    [IDS.test, 14],
    [IDS.packer, 17],
  ];
  for (const [id] of offsets) feed.set(id, { state: "running", good: 0, scrap: 0 });
  feed.members.set(`${IDS.amr}/running`, 1);
  const sim = createLineSim({ ids: IDS, robots: ROBOTS, belts: BELTS, depth: (p) => p[0] + p[1] });
  const plant: Plant = {
    sim,
    feed,
    t: 0,
    forcePhase: undefined,
    run(seconds, each) {
      const dt = 1 / 20;
      for (let n = 0; n < Math.round(seconds / dt); n++) {
        feed.time += dt * feed.speed;
        for (const [id, off] of offsets)
          feed.set(id, { good: Math.max(0, Math.floor((feed.time - off) / period)) });
        const inCycle = (((feed.time - 8) % period) + period) % period;
        const phase = plant.forcePhase ?? (inCycle > period - 5.8 ? 2 : 0);
        feed.members.set(`${IDS.press}/press_phase`, phase);
        stepLine(sim, feed, dt, plant.t, false);
        plant.t += dt;
        each?.();
      }
    },
  };
  return plant;
}
