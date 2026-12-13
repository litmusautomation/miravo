import { depthOf } from "@/floor/kit/iso";
import type { Compose } from "@/floor/runtime";
import { createBeltsRender, readBeltGeoms } from "@/floor/runtime/belts-render";
import { createChillerDriver } from "@/floor/runtime/drivers/chiller";
import { createCompressorDriver } from "@/floor/runtime/drivers/compressor";
import { createGauges } from "@/floor/runtime/drivers/gauges";
import { createGlints } from "@/floor/runtime/drivers/glints";
import { createLamps } from "@/floor/runtime/drivers/lamps";
import { createPumpDriver } from "@/floor/runtime/drivers/pump";
import { createSiteDriver } from "@/floor/runtime/drivers/site";
import { createFaults } from "@/floor/runtime/faults";
import type { FloorFeed } from "@/floor/runtime/feed";
import { createLineSim, resyncLine, stepLine } from "@/floor/runtime/line-sim";
import { createMachineData } from "@/floor/runtime/machine-data";
import { createMachineFx } from "@/floor/runtime/machine-fx";
import { createPackingRender } from "@/floor/runtime/packing-render";
import { createPressRender } from "@/floor/runtime/press-render";
import { createRobotRender } from "@/floor/runtime/robot-render";
import {
  type AssetStatus,
  assetStatus,
  type Lamp,
  lampOf,
  qualityWarning,
} from "@/floor/runtime/status";
import type { SmartFactoryIds } from "./assets";
import { ROBOTS } from "./scene";

export function utilitySpeed(feed: FloorFeed, ids: SmartFactoryIds, pipe: string): number {
  if (pipe === "air" || pipe === "air-charge") {
    const rated = feed.param(ids.receiver, "rated_flow_cfm");
    const cfm = feed.num(ids.receiver, pipe === "air" ? "machine_demand_cfm" : "supply_flow");
    return rated > 0 && cfm > 0 ? 6 + 26 * Math.min(1, cfm / rated) : 0;
  }
  if (pipe.startsWith("wash-")) return feed.station(ids.wash)?.state === "running" ? 12 : 0;
  const lpm = feed.num(ids.pump, "running") ? feed.num(ids.pump, "flow_rate") / 0.06 : 0;
  return Math.max(0, lpm) / 4;
}

const composeSmartFactory: Compose<SmartFactoryIds> = (scene) => {
  const { svg, P, feed, ids } = scene;
  const sim = createLineSim({
    ids,
    robots: ROBOTS,
    belts: readBeltGeoms(svg),
    depth: (p) => depthOf(p, P),
  });
  // ROBOTS lists the unload robot first, the packing robot second
  const robotIds = [ids.robot, ids.packer];
  const faults = createFaults(
    scene,
    sim.robots.map((motion, i) => ({ id: robotIds[i] ?? "", motion })),
    sim.belts,
  );
  const pumps = createPumpDriver(scene, faults.shake);
  const compressors = createCompressorDriver(scene, faults.shake);
  const chillers = createChillerDriver(scene, faults.shake);
  const site = createSiteDriver(scene, faults.shake);
  const stations = new Set([ids.cnc, ids.robot, ids.wash, ids.press, ids.test, ids.packer]);
  const num = (id: string, member: string, d = 0): number => feed.num(id, member, d);
  const bars = new Map<string, () => number>([
    [ids.cnc, () => num(ids.cnc, "spindle_load") / 100],
    [ids.wash, () => num(ids.wash, "motor_current") / 12],
    [ids.press, () => num(ids.press, "system_pressure") / 315],
    [
      ids.test,
      () => {
        const s = feed.station(ids.test);
        return s ? s.good / Math.max(1, s.good + s.scrap) : 0;
      },
    ],
  ]);
  const needles = new Map<string, () => number>([
    ["press", () => num(ids.press, "system_pressure") / 315],
    ["frl", () => num(ids.press, "clamp_pressure", num(ids.receiver, "header_pressure")) / 10],
  ]);
  const gauges = createGauges(scene, {
    needle: (name) =>
      compressors.needle(name) ??
      chillers.needle(name) ??
      site.needle(name) ??
      needles.get(name)?.(),
    bar: (id) =>
      pumps.bar(id) ?? compressors.bar(id) ?? chillers.bar(id) ?? site.bar(id) ?? bars.get(id)?.(),
    alertsHigh: (id) => id !== ids.test,
    ready: () => !!feed.station(ids.cnc),
  });
  const glints = createGlints(scene, (flow) => utilitySpeed(feed, ids, flow.id));
  const lamp = (id: string): Lamp =>
    stations.has(id) && !feed.station(id) && !feed.faults(id).length
      ? ""
      : lampOf(feed, id, "run_command");
  const lamps = createLamps(scene, lamp, (id) => qualityWarning(feed, id, "run_command"));
  const machine = createMachineFx(scene);
  const data = createMachineData(scene);
  const beltsRender = createBeltsRender(scene, sim.belts);
  const pressRender = createPressRender(scene, sim.press, faults.shake);
  const packingRender = createPackingRender(scene, sim.pack, sim.slots);
  const robotRenders = sim.robots.map((r) => createRobotRender(scene, r, sim.belts));

  return {
    data(lampTest) {
      lamps.draw(lampTest);
      data.draw();
    },
    draw({ sdt, t, still, introDone }) {
      sim.introDone = introDone;
      stepLine(sim, feed, sdt, t, still);
      const eyeOn = beltsRender.draw(t);
      pressRender.draw(t);
      machine.draw(sdt, t, eyeOn && num(ids.test, "inspecting") > 0);
      glints.draw(sdt);
      gauges.draw(sdt, t);
      pumps.draw(sdt, t, introDone);
      compressors.draw(sdt, t, introDone);
      chillers.draw(sdt, t, introDone);
      site.draw(sdt, t, introDone);
      packingRender.draw(feed.station(ids.test)?.scrap, feed.faults(ids.amr), t, still);
      for (const r of robotRenders) r.draw();
      faults.draw(sdt, t, sim.press.ram, introDone);
    },
    resync() {
      resyncLine(sim);
      machine.resync();
    },
    status(id): AssetStatus {
      if (stations.has(id) && !feed.faults(id).length)
        return [feed.station(id)?.state ?? "--", lamp(id)];
      return assetStatus(feed, id, "run_command");
    },
    debug: {
      robots: sim.robots.map((r) => r.state),
      belts: sim.belts,
      loader: sim.press.loader,
      unloader: sim.press.unloader,
      chute: sim.press.chute,
      die: sim.press.die,
      tote: {
        fill: (n: number) => {
          sim.pack.count = n;
        },
        swap: sim.pack.swap,
        lane: sim.pack.lane,
        amr: sim.pack.amr,
      },
      sim,
    },
  };
};

export { composeSmartFactory };
