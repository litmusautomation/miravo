import type { Compose } from "@/floor/runtime";
import { createBubbles } from "@/floor/runtime/drivers/bubbles";
import { createCompressorDriver } from "@/floor/runtime/drivers/compressor";
import { createGauges } from "@/floor/runtime/drivers/gauges";
import { createGlints } from "@/floor/runtime/drivers/glints";
import { createLamps } from "@/floor/runtime/drivers/lamps";
import { createMotorDriver } from "@/floor/runtime/drivers/motor";
import { createPumpDriver } from "@/floor/runtime/drivers/pump";
import { createTankDriver } from "@/floor/runtime/drivers/tank";
import { createShaker } from "@/floor/runtime/fx-kit";
import { clamp01 } from "@/floor/runtime/math";
import { assetStatus, lampOf } from "@/floor/runtime/status";
import type { WaterIds } from "./assets";

const glintSpeed = (pu: number): number => (pu > 0.002 ? 6 + 26 * clamp01(pu * 3) : 0);

const composeWater: Compose<WaterIds> = (scene) => {
  const { svg, feed, ids } = scene;
  const shake = createShaker(svg);
  const pumps = createPumpDriver(scene, shake);
  const blowers = createCompressorDriver(scene, shake);
  const mixers = createMotorDriver(scene, shake);
  const tanks = createTankDriver(scene);
  const drivers = [pumps, blowers, mixers, tanks];
  const lamps = createLamps(scene, (id) => lampOf(feed, id, "availability"));
  const gauges = createGauges(scene, {
    needle: (name) => blowers.needle(name) ?? 0,
    bar: (id) => drivers.reduce<number | undefined>((v, d) => v ?? d.bar(id), undefined) ?? 0,
    alertsHigh: () => true,
    ready: () => true,
  });
  const bubbles = createBubbles(scene, () => blowers.deliveredPu(ids.blower));

  const rated = (...of: string[]): number =>
    of.reduce((n, id) => n + feed.param(id, "rated_flow", 0), 0);
  const rawRated = (): number => rated(ids.rawPumpA, ids.rawPumpB);
  const distRated = (): number => rated(ids.distPumpA, ids.distPumpB);
  const share = (flow: number, of: number): number => (of > 0 ? flow / of : 0);
  const flow = (id: string, member: string): number => feed.num(id, member);
  const tankM3h = (id: string, member: string): number => flow(id, member) * 3.6;
  const speedOf = ({ id }: { readonly id: string }): number => {
    switch (id) {
      case "suction-a":
      case "raw-a":
        return glintSpeed(pumps.flowPu(ids.rawPumpA));
      case "suction-b":
      case "raw-b":
        return glintSpeed(pumps.flowPu(ids.rawPumpB));
      case "raw-in":
        return glintSpeed(
          share(flow(ids.rawPumpA, "flow_rate") + flow(ids.rawPumpB, "flow_rate"), rawRated()),
        );
      case "to-aeration":
      case "to-mix":
        return glintSpeed(share(tankM3h(ids.rawTank, "outflow_rate"), rawRated()));
      case "to-clarifier":
        return glintSpeed(share(tankM3h(ids.clarifier, "inflow_rate"), rawRated()));
      case "air":
        return glintSpeed(blowers.deliveredPu(ids.blower));
      case "tote":
      case "dosing":
        return glintSpeed(pumps.flowPu(ids.dosePump));
      case "sludge-draw":
      case "sludge":
        return glintSpeed(pumps.flowPu(ids.sludgePump));
      case "to-well":
        return glintSpeed(share(tankM3h(ids.clearWell, "inflow_rate"), distRated()));
      case "well-out":
      case "to-outfall":
        return glintSpeed(
          share(flow(ids.distPumpA, "flow_rate") + flow(ids.distPumpB, "flow_rate"), distRated()),
        );
      case "well-out-a":
      case "dist-a":
        return glintSpeed(pumps.flowPu(ids.distPumpA));
      case "well-out-b":
      case "dist-b":
        return glintSpeed(pumps.flowPu(ids.distPumpB));
      default:
        return 0;
    }
  };
  const glints = createGlints(scene, speedOf);

  return {
    data(lampTest) {
      lamps.draw(lampTest);
    },
    draw({ sdt, t, introDone }) {
      glints.draw(sdt);
      gauges.draw(sdt, t);
      for (const d of drivers) d.draw(sdt, t, introDone);
      bubbles.draw(t);
    },
    resync() {},
    status: (id) => assetStatus(feed, id, "availability"),
  };
};

export { composeWater };
