import type { AssetStatus, Compose } from "../../runtime";
import { createChillerDriver } from "../../runtime/drivers/chiller";
import { createCompressorDriver } from "../../runtime/drivers/compressor";
import { createGauges } from "../../runtime/drivers/gauges";
import { createGensetDriver } from "../../runtime/drivers/genset";
import { createGlints } from "../../runtime/drivers/glints";
import { createLamps } from "../../runtime/drivers/lamps";
import { createPumpDriver } from "../../runtime/drivers/pump";
import type { FloorFeed } from "../../runtime/feed";
import { createShaker } from "../../runtime/fx-kit";
import { createMachineData } from "../../runtime/machine-data";
import { createMachineFx } from "../../runtime/machine-fx";
import { clamp01 } from "../../runtime/math";
import { assetStatus } from "../../runtime/status";
import type { DetroitIds } from "./assets";
import { createProduction } from "./motion";

export function detroitStatus(feed: FloorFeed, ids: DetroitIds, id: string): AssetStatus {
  if (feed.station(id) || feed.faults(id).length) return assetStatus(feed, id, "availability");
  if (id === ids.generator) {
    if (feed.num(id, "running")) return ["running", "g"];
    if (feed.num(id, "run_command")) return ["starting", "a"];
    return feed.num(id, "available") ? ["standby", ""] : ["stopped", ""];
  }
  const state = feed.text(id, "availability_state");
  if (state === undefined && feed.num(id, "run_command", -1) === -1) return ["--", ""];
  return assetStatus(feed, id, "availability");
}

export function serviceSpeed(feed: FloorFeed, ids: DetroitIds, route: string): number {
  if (!route.startsWith("air"))
    return feed.num(ids.pump, "running") ? Math.max(0, feed.num(ids.pump, "flow_rate")) * 2 : 0;
  if (feed.num(ids.compressor, "header_pressure") <= 0) return 0;
  const demand = (id: string) => feed.num(id, "air_demand_cfm");
  const speed = (flow: number) => (flow > 0 ? 8 + 20 * clamp01(flow / 12) : 0);
  switch (route) {
    case "air-transfer":
      return speed(demand(ids.transfer));
    case "air-press":
      return speed(demand(ids.press));
    case "air-pack":
      return speed(demand(ids.pack));
    case "air-east":
      return speed(demand(ids.press) + demand(ids.pack));
    default:
      return speed(demand(ids.transfer) + demand(ids.press) + demand(ids.pack));
  }
}

export const composeDetroit: Compose<DetroitIds> = (scene) => {
  const { svg, ids, feed } = scene;
  const shake = createShaker(svg);
  const chiller = createChillerDriver(scene, shake);
  const compressor = createCompressorDriver(scene, shake);
  const pump = createPumpDriver(scene, shake);
  const generator = createGensetDriver(scene, shake);
  const drivers = [chiller, compressor, pump, generator];
  const status = (id: string) => detroitStatus(feed, ids, id);
  const lamps = createLamps(
    scene,
    (id) => status(id)[1],
    (id) => !!status(id)[2],
  );
  const glints = createGlints(scene, ({ id }) => serviceSpeed(feed, ids, id));
  const pressure = () => feed.num(ids.press, "system_pressure") / 315;
  const gauges = createGauges(scene, {
    needle(name) {
      if (name === "press") return pressure();
      if (name === "frl") return feed.num(ids.press, "clamp_pressure") / 10;
      return compressor.needle(name) ?? chiller.needle(name);
    },
    bar(id) {
      switch (id) {
        case ids.rough:
        case ids.finish:
          return feed.num(id, "spindle_load") / 100;
        case ids.press:
          return pressure();
        case ids.inspect:
          return feed.num(id, "speed_feedback") / feed.param(id, "design_speed_mps", 0.5);
        case ids.drive:
          return feed.num(id, "output_speed_rpm") / feed.param(id, "motor_rated_rpm", 1800);
        default:
          return pump.bar(id) ?? chiller.bar(id) ?? compressor.bar(id) ?? generator.bar(id);
      }
    },
    alertsHigh: (id) => id !== ids.inspect && id !== ids.drive,
    ready: () => !!feed.station(ids.rough),
  });
  const machine = createMachineFx(scene);
  const data = createMachineData(scene);
  const produce = createProduction(scene, shake);
  return {
    status,
    data(lampTest) {
      lamps.draw(lampTest);
      data.draw();
    },
    draw({ sdt, t, still, introDone }) {
      const scanning = produce(sdt, t, still);
      machine.draw(sdt, t, scanning);
      glints.draw(sdt);
      gauges.draw(sdt, t);
      for (const driver of drivers) driver.draw(sdt, t, introDone);
    },
    resync: machine.resync,
  };
};
